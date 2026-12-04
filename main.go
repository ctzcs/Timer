// 桌面置顶计时器：无边框透明窗口 + 托盘，仿实体视觉计时器外观。
// 前端为 frontend/ 下的纯静态页面，通过 mygo.call("Timer.xxx") 调用这里绑定的方法；
// 应用级状态（时长/声音/置顶/自启/语言）以这里为唯一事实源，变更后广播 state 事件，
// 托盘菜单勾选、设置窗口与主窗口据此保持一致。
package main

import (
	"archive/zip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	neturl "net/url"
	"os"
	"os/exec"
	urlpath "path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

const githubAPI = "https://api.github.com/repos/ctzcs/Timer/releases/latest"

// 上次通过 --update 触发的检查时间（unix 毫秒），用于去抖。
var lastAutoCheck int64

//go:embed all:frontend
var frontendFS embed.FS

//go:embed assets/tray.png
var trayIcon []byte

// UIState 是发给前端的完整状态。
type UIState struct {
	Version        string      `json:"version"`
	Minutes        int         `json:"minutes"`
	Sound          bool        `json:"sound"`
	AlwaysOnTop    bool        `json:"alwaysOnTop"`
	AutoStart      bool        `json:"autoStart"`
	Lang           string      `json:"lang"`
	Alarm          string      `json:"alarm"`
	Ringtone       string      `json:"ringtone"`
	RingtoneName   string      `json:"ringtoneName"`
	RingtoneURL    string      `json:"ringtoneUrl"`
	Volume         int         `json:"volume"`
	Theme          string      `json:"theme"`
	Opacity        int         `json:"opacity"`
	Scale          int         `json:"scale"`
	Notify         bool        `json:"notify"`
	Anim           bool        `json:"anim"`
	Mode           string      `json:"mode"`
	CycleWork      int         `json:"cycleWork"`
	CycleRest      int         `json:"cycleRest"`
	CycleLongEvery int         `json:"cycleLongEvery"`
	CycleLongRest  int         `json:"cycleLongRest"`
	CycleAuto      bool        `json:"cycleAuto"`
	Schedule       []CycleRule `json:"schedule"`
}

// RingtonePickResult 是选择自定义铃声文件的返回结果。
type RingtonePickResult struct {
	Cancelled bool   `json:"cancelled"`
	Name      string `json:"name"`
	Error     string `json:"error"`
}

// combinedFS 把内嵌前端资源与用户自定义铃声目录（custom-sound/<file>）合并给 mygo.SetFrontend 使用。
type combinedFS struct {
	web         fs.FS
	soundsDirFn func() string
}

func (c *combinedFS) Open(name string) (fs.File, error) {
	if strings.HasPrefix(name, "custom-sound/") {
		file := strings.TrimPrefix(name, "custom-sound/")
		if !safeAudioFilename(file) {
			return nil, fs.ErrNotExist
		}
		dir := c.soundsDirFn()
		if dir == "" {
			return nil, fs.ErrNotExist
		}
		return os.Open(filepath.Join(dir, file))
	}
	return c.web.Open(name)
}

// UpdateInfo 是检查更新的结果。
type UpdateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	HasUpdate bool   `json:"hasUpdate"`
	URL       string `json:"url"`
	Message   string `json:"message"` // 检查失败的原因，空表示成功
}

// stateEvent 把状态推给前端（所有窗口），托盘勾选与页面据此保持一致。
var stateEvent = mygo.NewEvent[UIState]("state")

// dueEvent 在 Go 侧检测到计时到达截止时间戳时推送给主窗口，
// 兜底 WebView2 隐藏到托盘或被遮挡时 requestAnimationFrame 停止的问题。
var dueEvent = mygo.NewEvent[int64]("due")

// ---- 界面文案（托盘/窗口标题）----

type labels struct {
	title           string
	showHide        string
	onTop           string
	sound           string
	autoStart       string
	settings        string
	quit            string
	pickAudioTitle  string
	audioFilterName string
}

func i18n(lang string) labels {
	switch lang {
	case "en":
		return labels{"Desktop Timer", "Show / Hide", "Always on Top", "Sound", "Launch at Login", "Settings…", "Quit", "Choose Ringtone Audio", "Audio Files"}
	case "ja":
		return labels{"デスクトップタイマー", "表示 / 非表示", "最前面に表示", "サウンド", "サインイン時に起動", "設定…", "終了", "アラーム音声を選択", "音声ファイル"}
	case "ru":
		return labels{"Таймер", "Показать / скрыть", "Поверх всех окон", "Звук", "Запуск при входе", "Настройки…", "Выход", "Выберите аудиофайл рингтона", "Аудиофайлы"}
	default:
		return labels{"桌面计时器", "显示 / 隐藏", "窗口置顶", "提示音", "开机自启", "设置…", "退出", "选择自定义铃声音频", "音频文件"}
	}
}

type timerApp struct {
	mu           sync.Mutex
	saveMu       sync.Mutex // 串行化 config.json 落盘，防止并发写盘乱序覆盖
	win          *mygo.Window // 主窗口（计时器）
	settingsWin  *mygo.Window // 设置窗口（存在时）
	tray         *mygo.Tray
	menu         *mygo.Menu
	items        map[string]*mygo.MenuItem // 托盘菜单项，重打标签/勾选用
	quitting     bool
	updateStaged bool // 已下载好新版本，退出后换文件重启
	wakeupTarget int64
	wakeupStop   chan struct{}
	trayStatus   string
	prefs        Prefs
}

var app timerApp

func (t *timerApp) snapshot() UIState {
	t.mu.Lock()
	p := t.prefs
	t.mu.Unlock()
	lang := p.Lang
	if !langs[lang] {
		lang = "zh-CN"
	}
	alarm := p.Alarm
	if !alarmModes[alarm] {
		alarm = "loop"
	}
	mode := p.Mode
	if !cycleModes[mode] {
		mode = modeCountdown
	}
	ringtone := p.Ringtone
	if !ringtonePresets[ringtone] {
		ringtone = "chime"
	}
	ringtoneURL := ""
	ringtoneName := p.RingtoneName
	if safeAudioFilename(p.RingtoneFile) {
		if dir := soundsDir(); dir != "" {
			if _, err := os.Stat(filepath.Join(dir, p.RingtoneFile)); err == nil {
				ringtoneURL = "/custom-sound/" + p.RingtoneFile
			}
		}
	}
	if ringtoneURL == "" {
		ringtoneName = ""
		if ringtone == "custom" {
			ringtone = "chime"
		}
	}
	vol := p.Volume
	if vol < 1 || vol > 100 {
		vol = 80
	}
	theme := p.Theme
	if !themes[theme] {
		theme = "light"
	}
	opacity := p.Opacity
	if opacity < 40 || opacity > 100 {
		opacity = 100
	}
	scale := p.Scale
	if !scales[scale] {
		scale = 100
	}
	return UIState{
		Version:        appVersion,
		Minutes:        p.Minutes,
		Sound:          p.Sound,
		AlwaysOnTop:    p.AlwaysOnTop,
		AutoStart:      mygo.App.OpenAtLogin(),
		Lang:           lang,
		Alarm:          alarm,
		Ringtone:       ringtone,
		RingtoneName:   ringtoneName,
		RingtoneURL:    ringtoneURL,
		Volume:         vol,
		Theme:          theme,
		Opacity:        opacity,
		Scale:          scale,
		Notify:         p.Notify,
		Anim:           p.Anim,
		Mode:           mode,
		CycleWork:      p.CycleWork,
		CycleRest:      p.CycleRest,
		CycleLongEvery: p.CycleLongEvery,
		CycleLongRest:  p.CycleLongRest,
		CycleAuto:      p.CycleAuto,
		Schedule:       p.Schedule,
	}
}

// syncState 回写托盘菜单文案与勾选、重装快照，并把状态广播给所有窗口。
func (t *timerApp) syncState() {
	s := t.snapshot()
	l := i18n(s.Lang)
	texts := map[string]string{
		"toggle": l.showHide, "ontop": l.onTop, "sound": l.sound,
		"autostart": l.autoStart, "settings": l.settings, "quit": l.quit,
	}
	t.mu.Lock()
	items := t.items
	win, tray, menu := t.win, t.tray, t.menu
	t.mu.Unlock()

	for id, item := range items {
		if item == nil {
			continue
		}
		if txt, ok := texts[id]; ok {
			item.SetLabel(txt)
		}
	}
	if item := items["ontop"]; item != nil {
		item.SetChecked(s.AlwaysOnTop)
	}
	if item := items["sound"]; item != nil {
		item.SetChecked(s.Sound)
	}
	if item := items["autostart"]; item != nil {
		item.SetChecked(s.AutoStart)
	}
	// MyGo 的托盘菜单是安装时的快照，SetChecked/SetLabel 不会自动更新它
	// （UpdateMenuItem 只刷新应用/窗口菜单），必须重装快照，下次弹出才生效。
	if tray != nil && menu != nil {
		tray.SetMenu(menu)
	}
	t.refreshTrayTip()
	if win != nil {
		win.SetTitle(l.title)
	}
	if sw := t.settings(); sw != nil {
		sw.SetTitle(l.settings)
	}
	for _, w := range mygo.Windows() {
		if err := stateEvent.Emit(w, s); err != nil {
			log.Printf("emit state: %v", err)
		}
	}
}

func (t *timerApp) settings() *mygo.Window {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.settingsWin
}

func (t *timerApp) persistPrefs() {
	t.saveMu.Lock()
	defer t.saveMu.Unlock()
	t.mu.Lock()
	p := t.prefs
	t.mu.Unlock()
	if err := writePrefs(p); err != nil {
		log.Printf("save prefs: %v", err)
	}
}

// ---- 绑定给前端的服务（JS 里 mygo.call("Timer.xxx")）----

// LoadSettings 返回完整状态；首次启动给默认值。
func (t *timerApp) LoadSettings() UIState {
	return t.snapshot()
}

// SaveMinutes 保存自定义时长（分钟）。
func (t *timerApp) SaveMinutes(min int) {
	if min < 1 || min > 99 {
		return
	}
	t.mu.Lock()
	t.prefs.Minutes = min
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetSound 切换提示音。
func (t *timerApp) SetSound(v bool) {
	t.mu.Lock()
	t.prefs.Sound = v
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetAlwaysOnTop 切换置顶。
func (t *timerApp) SetAlwaysOnTop(v bool) {
	t.mu.Lock()
	win := t.win
	t.mu.Unlock()
	if win == nil {
		return
	}
	win.SetAlwaysOnTop(v)
	t.mu.Lock()
	t.prefs.AlwaysOnTop = v
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetAutoStart 切换开机自启（Windows：HKCU Run 注册表项）。
func (t *timerApp) SetAutoStart(v bool) {
	if err := mygo.App.SetOpenAtLogin(v); err != nil {
		log.Printf("set open at login: %v", err)
	}
	t.syncState()
}

// SetLang 切换界面语言（zh-CN / en / ja / ru）。
func (t *timerApp) SetLang(lang string) {
	if !langs[lang] {
		return
	}
	t.mu.Lock()
	t.prefs.Lang = lang
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetAlarm 设置到点铃声时长（once / 10 / 30 / loop）。
func (t *timerApp) SetAlarm(mode string) {
	if !alarmModes[mode] {
		return
	}
	t.mu.Lock()
	t.prefs.Alarm = mode
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// OpenSettings 打开或前置设置窗口（供主界面控制条调用）。
func (t *timerApp) OpenSettings() {
	t.openSettings()
}

func (t *timerApp) refreshTrayTip() {
	t.mu.Lock()
	tray := t.tray
	lang := t.prefs.Lang
	status := t.trayStatus
	t.mu.Unlock()
	if tray == nil {
		return
	}
	tip := i18n(lang).title
	if status != "" {
		tip = tip + " · " + status
	}
	tray.SetToolTip(tip)
}

// UpdateTrayTip 更新托盘悬停提示中的实时倒计时摘要（空串恢复默认标题）。
func (t *timerApp) UpdateTrayTip(status string) {
	status = strings.TrimSpace(status)
	runes := []rune(status)
	if len(runes) > 48 {
		status = string(runes[:48])
	}
	t.mu.Lock()
	if t.trayStatus == status {
		t.mu.Unlock()
		return
	}
	t.trayStatus = status
	t.mu.Unlock()
	t.refreshTrayTip()
}

// SetTheme 切换外观主题（light / dark / system）。
func (t *timerApp) SetTheme(theme string) {
	if !themes[theme] {
		return
	}
	t.mu.Lock()
	t.prefs.Theme = theme
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetOpacity 设置非悬停闲置透明度（40–100）。
func (t *timerApp) SetOpacity(v int) {
	if v < 40 {
		v = 40
	} else if v > 100 {
		v = 100
	}
	t.mu.Lock()
	t.prefs.Opacity = v
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetScale 切换机身尺寸档位（80 / 100 / 115）。
func (t *timerApp) SetScale(scale int) {
	if !scales[scale] {
		return
	}
	t.mu.Lock()
	t.prefs.Scale = scale
	win := t.win
	t.mu.Unlock()
	if win != nil {
		w, h := windowSizeForScale(scale)
		win.SetSize(w, h)
		ensureWindowOnScreen(win)
	}
	t.persistPrefs()
	t.syncState()
}

// SetNotify 开关到点桌面通知。
func (t *timerApp) SetNotify(v bool) {
	t.mu.Lock()
	t.prefs.Notify = v
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// Notify 弹出系统桌面通知（Silent=true，由内置/自定义铃声负责发声）。
func (t *timerApp) Notify(title, body string) {
	t.mu.Lock()
	enabled := t.prefs.Notify
	lang := t.prefs.Lang
	t.mu.Unlock()
	if !enabled || !mygo.NotificationsSupported() {
		return
	}
	if strings.TrimSpace(title) == "" {
		title = i18n(lang).title
	}
	n := mygo.NewNotification(mygo.NotificationOptions{
		ID:     "timer-alarm",
		Title:  title,
		Body:   body,
		Silent: true,
	})
	n.OnClick(func() {
		t.mu.Lock()
		win := t.win
		t.mu.Unlock()
		if win != nil {
			ensureWindowOnScreen(win)
			win.Show()
			win.Focus()
		}
	})
	if err := n.Show(); err != nil {
		log.Printf("show notification: %v", err)
	}
}

// SetRingtone 切换内置或自定义铃声。
func (t *timerApp) SetRingtone(preset string) {
	if !ringtonePresets[preset] {
		return
	}
	t.mu.Lock()
	if preset == "custom" && !safeAudioFilename(t.prefs.RingtoneFile) {
		t.mu.Unlock()
		return
	}
	t.prefs.Ringtone = preset
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetVolume 设置铃声音量（1–100）。
func (t *timerApp) SetVolume(vol int) {
	if vol < 1 {
		vol = 1
	} else if vol > 100 {
		vol = 100
	}
	t.mu.Lock()
	t.prefs.Volume = vol
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// ClearCustomRingtone 删除已导入的自定义铃声并切回默认铃声。
func (t *timerApp) ClearCustomRingtone() {
	t.mu.Lock()
	oldFile := t.prefs.RingtoneFile
	t.prefs.RingtoneFile = ""
	t.prefs.RingtoneName = ""
	if t.prefs.Ringtone == "custom" {
		t.prefs.Ringtone = "chime"
	}
	t.mu.Unlock()
	if dir := soundsDir(); dir != "" && safeAudioFilename(oldFile) {
		_ = os.Remove(filepath.Join(dir, oldFile))
	}
	t.persistPrefs()
	t.syncState()
}

// PickRingtone 打开系统文件选择器导入自定义音频（最大 20 MB）。
func (t *timerApp) PickRingtone() (RingtonePickResult, error) {
	t.mu.Lock()
	sw := t.settingsWin
	lang := t.prefs.Lang
	t.mu.Unlock()

	l := i18n(lang)
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: sw,
		Title:  l.pickAudioTitle,
		Filters: []mygo.FileFilter{
			{Name: l.audioFilterName, Extensions: []string{"mp3", "wav", "ogg", "m4a", "flac", "webm"}},
		},
	})
	if err != nil {
		return RingtonePickResult{Error: err.Error()}, nil
	}
	if len(paths) == 0 {
		return RingtonePickResult{Cancelled: true}, nil
	}
	srcPath := paths[0]
	ext := strings.ToLower(filepath.Ext(srcPath))
	if !allowedAudioExts[ext] {
		return RingtonePickResult{Error: "unsupported audio format"}, nil
	}
	info, err := os.Stat(srcPath)
	if err != nil {
		return RingtonePickResult{Error: err.Error()}, nil
	}
	if info.Size() > maxRingtoneBytes {
		return RingtonePickResult{Error: "file_too_large"}, nil
	}
	dir := soundsDir()
	if dir == "" {
		return RingtonePickResult{Error: "sounds directory unavailable"}, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return RingtonePickResult{Error: err.Error()}, nil
	}
	newName := fmt.Sprintf("ringtone-%d%s", time.Now().UnixMilli(), ext)
	dstPath := filepath.Join(dir, newName)
	src, err := os.Open(srcPath)
	if err != nil {
		return RingtonePickResult{Error: err.Error()}, nil
	}
	dst, err := os.Create(dstPath)
	if err != nil {
		src.Close()
		return RingtonePickResult{Error: err.Error()}, nil
	}
	_, copyErr := io.Copy(dst, io.LimitReader(src, maxRingtoneBytes+1))
	src.Close()
	closeErr := dst.Close()
	if copyErr != nil {
		_ = os.Remove(dstPath)
		return RingtonePickResult{Error: copyErr.Error()}, nil
	}
	if closeErr != nil {
		_ = os.Remove(dstPath)
		return RingtonePickResult{Error: closeErr.Error()}, nil
	}
	// 清理旧的自定义铃声文件，避免占用磁盘
	if entries, err := os.ReadDir(dir); err == nil {
		for _, e := range entries {
			if !e.IsDir() && strings.HasPrefix(e.Name(), "ringtone-") && e.Name() != newName {
				_ = os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}

	displayName := filepath.Base(srcPath)
	t.mu.Lock()
	t.prefs.Ringtone = "custom"
	t.prefs.RingtoneFile = newName
	t.prefs.RingtoneName = displayName
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
	return RingtonePickResult{Name: displayName}, nil
}

// SetAnim 开关动态效果。
func (t *timerApp) SetAnim(v bool) {
	t.mu.Lock()
	t.prefs.Anim = v
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SetMode 切换计时模式（countdown / cycle）。
func (t *timerApp) SetMode(mode string) {
	if !cycleModes[mode] {
		return
	}
	t.mu.Lock()
	t.prefs.Mode = mode
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SaveCycle 保存循环作息参数（时长分钟 1–99、间隔 0–99，出界的保持原值）。
func (t *timerApp) SaveCycle(work, rest, longEvery, longRest int, auto bool) {
	t.saveCyclePartial(&work, &rest, &longEvery, &longRest, &auto)
}

// saveCyclePartial 只更新给到的字段（nil 表示不动），一次改动广播一次状态。
func (t *timerApp) saveCyclePartial(work, rest, longEvery, longRest *int, auto *bool) {
	t.mu.Lock()
	if work != nil && *work >= 1 && *work <= 99 {
		t.prefs.CycleWork = *work
	}
	if rest != nil && *rest >= 1 && *rest <= 99 {
		t.prefs.CycleRest = *rest
	}
	if longEvery != nil && *longEvery >= 0 && *longEvery <= 99 {
		t.prefs.CycleLongEvery = *longEvery
	}
	if longRest != nil && *longRest >= 1 && *longRest <= 99 {
		t.prefs.CycleLongRest = *longRest
	}
	if auto != nil {
		t.prefs.CycleAuto = *auto
	}
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// SaveSchedule 整表保存每日课表；非法条目剔除后按开始时间排序落盘。
func (t *timerApp) SaveSchedule(rules []CycleRule) {
	t.mu.Lock()
	t.prefs.Schedule = sanitizeSchedule(rules)
	t.mu.Unlock()
	t.persistPrefs()
	t.syncState()
}

// HideToTray 隐藏主窗口（托盘仍在）。
func (t *timerApp) HideToTray() {
	t.mu.Lock()
	win := t.win
	t.mu.Unlock()
	if win != nil {
		win.Hide()
	}
}

// Reveal 在窗口隐藏时将其无焦点唤回前台（如隐藏到托盘期间到点响铃），
// 并确保窗口落在可见屏幕内。
func (t *timerApp) Reveal() {
	t.mu.Lock()
	win := t.win
	t.mu.Unlock()
	if win == nil {
		return
	}
	ensureWindowOnScreen(win)
	if !win.IsVisible() {
		win.ShowInactive()
	}
}

// ScheduleWakeup 由前端登记当前计时截止时间戳（unix 毫秒，<=0 取消）。
// 独立于 WebView2 的 requestAnimationFrame，保证窗口隐藏到托盘、被全屏遮挡
// 或系统休眠唤醒后，到点仍能准时向主窗口派发 due 事件。
func (t *timerApp) ScheduleWakeup(endTsMs int64) {
	t.mu.Lock()
	if t.wakeupStop != nil {
		close(t.wakeupStop)
		t.wakeupStop = nil
	}
	t.wakeupTarget = endTsMs
	if endTsMs <= 0 {
		t.mu.Unlock()
		return
	}
	stop := make(chan struct{})
	t.wakeupStop = stop
	t.mu.Unlock()

	go func(target int64, stopCh <-chan struct{}) {
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()
		for {
			if time.Now().UnixMilli() >= target {
				t.mu.Lock()
				win := t.win
				active := t.wakeupStop == stopCh && t.wakeupTarget == target
				if active {
					t.wakeupTarget = 0
					t.wakeupStop = nil
				}
				t.mu.Unlock()
				if active && win != nil {
					if err := dueEvent.Emit(win, target); err != nil {
						log.Printf("emit due: %v", err)
					}
				}
				return
			}
			select {
			case <-stopCh:
				return
			case <-ticker.C:
			}
		}
	}(endTsMs, stop)
}

// Quit 真正退出程序（绕过“隐藏到托盘”的关闭拦截）。
func (t *timerApp) Quit() {
	t.ScheduleWakeup(0)
	t.mu.Lock()
	t.quitting = true
	t.mu.Unlock()
	mygo.App.Quit()
}

// ---- 自动更新 ----

// updateNow 检查并应用更新（--update 调试参数与 TIMER_UPDATE_ON_START 自检共用）。
func (t *timerApp) updateNow() {
	info := t.CheckUpdate()
	log.Printf("check update: latest=%s hasUpdate=%v url=%s msg=%q",
		info.Latest, info.HasUpdate, info.URL, info.Message)
	if info.HasUpdate && info.URL != "" {
		if err := t.ApplyUpdate(info.URL); err != nil {
			log.Printf("apply update: %v", err)
		}
	}
}

// CheckUpdate 查询 GitHub 最新 Release 并与当前版本比较。
// 可用环境变量 TIMER_RELEASE_API 覆盖查询地址（测试/镜像）；
// GitHub API 不可用（被限流/拦截，常见 403）时，回退到 releases/latest
// 页面的 302 重定向解析——github.com 的 HTML 比域名 API 稳定得多。
func (t *timerApp) CheckUpdate() UpdateInfo {
	if api := os.Getenv("TIMER_RELEASE_API"); api != "" {
		return t.checkViaAPI(api)
	}
	info := t.checkViaAPI(githubAPI)
	if info.Message == "" {
		return info
	}
	return t.checkViaRedirect()
}

func (t *timerApp) checkViaAPI(api string) UpdateInfo {
	info := UpdateInfo{Current: appVersion}
	client := &http.Client{Timeout: 15 * time.Second}
	req, err := http.NewRequest(http.MethodGet, api, nil)
	if err != nil {
		info.Message = err.Error()
		return info
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil {
		info.Message = err.Error()
		return info
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotFound:
		info.Message = "no published release"
		return info
	case resp.StatusCode != http.StatusOK:
		info.Message = "HTTP " + resp.Status
		return info
	}
	var payload struct {
		TagName string `json:"tag_name"`
		Assets  []struct {
			Name               string `json:"name"`
			BrowserDownloadURL string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		info.Message = err.Error()
		return info
	}
	info.Latest = strings.TrimPrefix(strings.TrimPrefix(payload.TagName, "v"), "V")
	info.HasUpdate = newerVersion(info.Latest, appVersion)
	assetRe := regexp.MustCompile(`^timer-v.+-(windows-amd64)\.zip$`)
	for _, a := range payload.Assets {
		if assetRe.MatchString(a.Name) {
			info.URL = a.BrowserDownloadURL
			break
		}
	}
	if info.HasUpdate && info.URL == "" {
		info.HasUpdate = false
		info.Message = "release has no windows-amd64 zip asset"
	}
	return info
}

// checkViaRedirect 通过 releases/latest 的 302 Location（…/releases/tag/vX.Y.Z）
// 解析最新版本号；不跟随重定向以避免下载整页 HTML，下载地址按发布包命名规则构造。
func (t *timerApp) checkViaRedirect() UpdateInfo {
	info := UpdateInfo{Current: appVersion}
	client := &http.Client{
		Timeout: 15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err := client.Get("https://github.com/ctzcs/Timer/releases/latest")
	if err != nil {
		info.Message = err.Error()
		return info
	}
	defer resp.Body.Close()

	target := resp.Header.Get("Location")
	if target == "" && resp.Request != nil && resp.Request.URL != nil {
		target = resp.Request.URL.Path
	}
	tag := ""
	parts := strings.Split(strings.SplitN(target, "?", 2)[0], "/")
	for i, p := range parts {
		if p == "tag" && i+1 < len(parts) {
			tag = parts[i+1]
		}
	}
	if tag == "" {
		info.Message = "no published release"
		return info
	}
	info.Latest = strings.TrimPrefix(strings.TrimPrefix(tag, "v"), "V")
	info.HasUpdate = newerVersion(info.Latest, appVersion)
	if info.HasUpdate {
		info.URL = fmt.Sprintf(
			"https://github.com/ctzcs/Timer/releases/download/v%s/timer-v%s-windows-amd64.zip",
			info.Latest, info.Latest)
	}
	return info
}

// newerVersion 按 major.minor.patch 及预发布后缀比较 latest 是否比 current 新。
// 同主次修订号下，正式版（无后缀）高于预发布版（如 0.3.0 > 0.3.0-beta.1）。
func newerVersion(latest, current string) bool {
	parse := func(v string) ([3]int, string) {
		var out [3]int
		v = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(v), "v"), "V")
		core, pre, _ := strings.Cut(v, "-")
		core, _, _ = strings.Cut(core, "+")
		for i, part := range strings.SplitN(core, ".", 3) {
			if i > 2 {
				break
			}
			n := 0
			for _, r := range part {
				if r < '0' || r > '9' {
					break
				}
				n = n*10 + int(r-'0')
			}
			out[i] = n
		}
		return out, pre
	}
	a, preA := parse(latest)
	b, preB := parse(current)
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	if preA == preB {
		return false
	}
	if preA == "" {
		return true // 正式版高于同号预发布版
	}
	if preB == "" {
		return false
	}
	return preA > preB
}

// ApplyUpdate 下载新版 zip、解出 timer.exe 并标记待更新；
// 应用退出后由 swapAndRestart 换文件并重启。
func (t *timerApp) ApplyUpdate(url string) error {
	t.mu.Lock()
	staged := t.updateStaged
	t.mu.Unlock()
	if staged {
		return nil // 防重入：更新已就绪（参数被重复转发时）
	}
	if url == "" {
		return errors.New("empty update url")
	}
	if !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "http://") {
		return errors.New("unsupported update url scheme")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Dir(exe)
	zipPath := filepath.Join(dir, "update.zip")
	newExe := exe + ".new"

	client := &http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %s", resp.Status)
	}
	f, err := os.Create(zipPath)
	if err != nil {
		if os.IsPermission(err) {
			return errors.New("no write permission in app directory")
		}
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		os.Remove(zipPath)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(zipPath)
		return err
	}

	if err := verifyUpdateZipChecksum(client, url, zipPath); err != nil {
		os.Remove(zipPath)
		return err
	}

	// 从包里解出 timer.exe
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		os.Remove(zipPath)
		return err
	}
	var exeFile *zip.File
	for _, entry := range zr.File {
		if entry.Name == "timer.exe" {
			exeFile = entry
			break
		}
	}
	if exeFile == nil {
		zr.Close()
		os.Remove(zipPath)
		return errors.New("update package missing timer.exe")
	}
	src, err := exeFile.Open()
	if err != nil {
		zr.Close()
		os.Remove(zipPath)
		return err
	}
	dst, err := os.Create(newExe)
	if err != nil {
		src.Close()
		zr.Close()
		os.Remove(zipPath)
		return err
	}
	_, copyErr := io.Copy(dst, src)
	src.Close()
	closeErr := dst.Close()
	zr.Close()
	os.Remove(zipPath)
	if copyErr != nil {
		os.Remove(newExe)
		return copyErr
	}
	if closeErr != nil {
		os.Remove(newExe)
		return closeErr
	}

	t.mu.Lock()
	t.updateStaged = true
	t.mu.Unlock()
	t.Quit() // 退出后 main 里换文件重启
	return nil
}

func windowSizeForScale(scale int) (int, int) {
	switch scale {
	case 80:
		return 456, 136
	case 115:
		return 644, 190
	default:
		return 560, 164
	}
}

func parseChecksumForFile(content []byte, filename string) (string, bool) {
	for _, line := range strings.Split(string(content), "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 2 {
			continue
		}
		hash := strings.ToLower(fields[0])
		if len(hash) != 64 {
			continue
		}
		if _, err := hex.DecodeString(hash); err != nil {
			continue
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name == filename || urlpath.Base(name) == filename {
			return hash, true
		}
	}
	return "", false
}

func verifyFileSHA256(filePath, expectedHex string) error {
	f, err := os.Open(filePath)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(got, strings.TrimSpace(expectedHex)) {
		return fmt.Errorf("checksum mismatch: got %s, want %s", got, expectedHex)
	}
	return nil
}

func verifyUpdateZipChecksum(client *http.Client, zipURL, zipPath string) error {
	u, err := neturl.Parse(zipURL)
	if err != nil {
		return nil
	}
	zipName := urlpath.Base(u.Path)
	u.Path = urlpath.Join(urlpath.Dir(u.Path), "checksums.txt")
	req, err := http.NewRequest(http.MethodGet, u.String(), nil)
	if err != nil {
		return nil
	}
	c := &http.Client{Timeout: 15 * time.Second}
	if client != nil && client.Transport != nil {
		c.Transport = client.Transport
	}
	resp, err := c.Do(req)
	if err != nil {
		log.Printf("skip checksum check: %v", err)
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil // 旧版本无 checksums.txt 时兼容放行
	}
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return nil
	}
	expected, ok := parseChecksumForFile(body, zipName)
	if !ok {
		return nil
	}
	return verifyFileSHA256(zipPath, expected)
}

func (t *timerApp) updatePending() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.updateStaged
}

// swapAndRestart 在旧进程退出后执行：换文件并启动新版本。
func swapAndRestart() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	dir := filepath.Dir(exe)
	old := exe + ".old"
	newExe := exe + ".new"
	_ = os.Remove(old)
	if err := os.Rename(exe, old); err != nil {
		log.Printf("update swap: %v", err)
		return
	}
	if err := os.Rename(newExe, exe); err != nil {
		log.Printf("update swap: %v", err)
		_ = os.Rename(old, exe) // 回滚
		return
	}
	// 带 --wait-restart 启动新版本：仅该模式下新进程会在旧进程彻底释放单实例锁前
	// 短暂重试，避免普通二次启动误触发重复参数转发。
	// 注意别用 os.StartProcess：ProcAttr 不带 Files 时 Windows 上报 invalid argument。
	cmd := exec.Command(exe, "--wait-restart")
	cmd.Dir = dir
	if err := cmd.Start(); err != nil {
		log.Printf("update restart: %v", err)
		return
	}
	_ = cmd.Process.Release()
}

// windowOnDisplays 判断窗口是否有足够面积落在当前任意显示器的工作区内。
func windowOnDisplays(b mygo.Rectangle, displays []mygo.Display) bool {
	if len(displays) == 0 || b.Width <= 0 || b.Height <= 0 {
		return true
	}
	const minVisible = 40
	for _, d := range displays {
		wa := d.WorkArea
		if wa.Width <= 0 || wa.Height <= 0 {
			wa = d.Bounds
		}
		left := max(b.X, wa.X)
		top := max(b.Y, wa.Y)
		right := min(b.X+b.Width, wa.X+wa.Width)
		bottom := min(b.Y+b.Height, wa.Y+wa.Height)
		if right-left >= minVisible && bottom-top >= minVisible {
			return true
		}
	}
	return false
}

// ensureWindowOnScreen 防止拔掉外接显示器或改分辨率后，无任务栏的置顶窗体落到屏外失踪。
func ensureWindowOnScreen(win *mygo.Window) {
	if win == nil {
		return
	}
	if !windowOnDisplays(win.Bounds(), mygo.Screen.Displays()) {
		win.Center()
	}
}

// makeToolWindow 给窗口加 WS_EX_TOOLWINDOW 样式：Windows 保证这类窗口
// 不出现在任务栏和 Alt+Tab（托盘部件的标准做法；MyGo 的 SkipTaskbar 走
// ITaskbarList3::DeleteTab，实测不能稳定覆盖 WebView2 场景）。
func makeToolWindow(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	user32 := syscall.NewLazyDLL("user32.dll")
	get := user32.NewProc("GetWindowLongPtrW")
	set := user32.NewProc("SetWindowLongPtrW")
	const gwlExStyle = ^uintptr(19) // -20
	const wsExToolWindow = 0x00000080
	ex, _, _ := get.Call(hwnd, gwlExStyle)
	set.Call(hwnd, gwlExStyle, ex|wsExToolWindow)
}

// ---- 设置窗口 ----

func (t *timerApp) openSettings() {
	if sw := t.settings(); sw != nil {
		sw.Show()
		sw.Focus()
		return
	}
	t.mu.Lock()
	main := t.win
	lang := t.prefs.Lang
	t.mu.Unlock()

	opts := mygo.WindowOptions{
		Title:           i18n(lang).settings,
		URL:             "/settings.html",
		Width:           660,
		Height:          500, // 左导航右内容的两栏卡片布局；窗口可拉伸，右栏内部滚动
		DisableMinimize: true, // 无任务栏按钮，最小化会“失踪”
		SkipTaskbar:     true,
	}
	if main != nil {
		opts.Parent = main // 挂在主窗口下，聚焦行为跟随
	}
	sw := mygo.NewWindow(opts)
	sw.SetMinimumSize(560, 420)
	_ = sw.SetIcon(trayIcon)
	makeToolWindow(sw.NativeHandle())
	t.mu.Lock()
	t.settingsWin = sw
	t.mu.Unlock()
	sw.OnClosed(func() {
		t.mu.Lock()
		t.settingsWin = nil
		t.mu.Unlock()
	})
}

// ---- 偏好读写 ----
// （实现见 prefs.go：config.json 读写 + 结构版本迁移）

// ---- 窗口与托盘 ----

func createWindow(start Prefs) {
	w, h := windowSizeForScale(start.Scale)
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:         i18n(start.Lang).title,
		URL:           "/",
		Width:         w,
		Height:        h,
		Frameless:     true,
		Transparent:   true,
		DisableShadow: true, // 阴影由页面内 CSS 绘制，避免 DWM 矩形阴影穿帮
		AlwaysOnTop:   start.AlwaysOnTop,
		SkipTaskbar:   true,
		DisableResize: true,
		StateKey:      "main", // 自动记忆/恢复窗口位置
	})
	app.mu.Lock()
	app.win = win
	app.mu.Unlock()

	// 双保险：确保任务栏和 Alt+Tab 里都没有图标（只存在于托盘）
	_ = win.SetIcon(trayIcon)
	makeToolWindow(win.NativeHandle())
	ensureWindowOnScreen(win)
	mygo.Screen.OnDisplaysChanged(func() {
		ensureWindowOnScreen(win)
	})

	// 点关闭 → 隐藏到托盘；托盘“退出”才会真正结束。
	win.OnClose(func(e *mygo.CloseEvent) {
		app.mu.Lock()
		quitting := app.quitting
		app.mu.Unlock()
		if !quitting {
			e.PreventDefault()
			win.Hide()
		}
	})
}

func createTray(start Prefs) {
	l := i18n(start.Lang)
	app.mu.Lock()
	app.items = map[string]*mygo.MenuItem{
		"toggle": {ID: "toggle", Label: l.showHide, Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
			t := &app
			t.mu.Lock()
			win := t.win
			t.mu.Unlock()
			if win == nil {
				return
			}
			if win.IsVisible() {
				win.Hide()
			} else {
				ensureWindowOnScreen(win)
				win.Show()
			}
		}},
		"ontop": {ID: "ontop", Label: l.onTop, Type: mygo.MenuItemCheckbox, Checked: start.AlwaysOnTop,
			Click: func(item *mygo.MenuItem, _ *mygo.Window) { app.SetAlwaysOnTop(item.IsChecked()) }},
		"sound": {ID: "sound", Label: l.sound, Type: mygo.MenuItemCheckbox, Checked: start.Sound,
			Click: func(item *mygo.MenuItem, _ *mygo.Window) { app.SetSound(item.IsChecked()) }},
		"autostart": {ID: "autostart", Label: l.autoStart, Type: mygo.MenuItemCheckbox, Checked: mygo.App.OpenAtLogin(),
			Click: func(item *mygo.MenuItem, _ *mygo.Window) { app.SetAutoStart(item.IsChecked()) }},
		"settings": {ID: "settings", Label: l.settings,
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) { app.openSettings() }},
		"quit": {ID: "quit", Label: l.quit, Click: func(_ *mygo.MenuItem, _ *mygo.Window) { app.Quit() }},
	}
	app.mu.Unlock()

	menu := mygo.NewMenu([]*mygo.MenuItem{
		app.items["toggle"],
		mygo.Separator(),
		app.items["ontop"],
		app.items["sound"],
		app.items["autostart"],
		app.items["settings"],
		mygo.Separator(),
		app.items["quit"],
	})
	app.mu.Lock()
	app.menu = menu
	app.mu.Unlock()

	tray, err := mygo.NewTray(mygo.TrayOptions{
		Icon:    trayIcon,
		ToolTip: i18n(start.Lang).title,
		Menu:    menu,
	})
	if err != nil {
		log.Printf("托盘创建失败: %v", err)
		return
	}
	app.mu.Lock()
	app.tray = tray
	app.mu.Unlock()
}

// applySetFlag 处理 --set name=on|off|zh-CN|en|ja|ru 调试参数。
func (t *timerApp) applySetFlag(kv string) {
	name, val, ok := strings.Cut(kv, "=")
	if !ok {
		return
	}
	switch name {
	case "sound":
		t.SetSound(val == "on" || val == "true" || val == "1")
	case "pin":
		t.SetAlwaysOnTop(val == "on" || val == "true" || val == "1")
	case "autostart":
		t.SetAutoStart(val == "on" || val == "true" || val == "1")
	case "lang":
		t.SetLang(val)
	case "alarm":
		t.SetAlarm(val)
	case "ringtone":
		t.SetRingtone(val)
	case "volume":
		if n, err := strconv.Atoi(val); err == nil {
			t.SetVolume(n)
		}
	case "theme":
		t.SetTheme(val)
	case "opacity":
		if n, err := strconv.Atoi(val); err == nil {
			t.SetOpacity(n)
		}
	case "scale":
		if n, err := strconv.Atoi(val); err == nil {
			t.SetScale(n)
		}
	case "notify":
		t.SetNotify(val == "on" || val == "true" || val == "1")
	case "anim":
		t.SetAnim(val == "on" || val == "true" || val == "1")
	case "mode":
		t.SetMode(val)
	case "cyclework", "cyclerest", "cyclelongevery", "cyclelongrest":
		// 只改一个字段，其余保持当前值
		n, err := strconv.Atoi(val)
		if err != nil {
			return
		}
		t.mu.Lock()
		work, rest, longEvery, longRest, auto := t.prefs.CycleWork, t.prefs.CycleRest, t.prefs.CycleLongEvery, t.prefs.CycleLongRest, t.prefs.CycleAuto
		t.mu.Unlock()
		switch name {
		case "cyclework":
			t.saveCyclePartial(&n, &rest, &longEvery, &longRest, &auto)
		case "cyclerest":
			t.saveCyclePartial(&work, &n, &longEvery, &longRest, &auto)
		case "cyclelongevery":
			t.saveCyclePartial(&work, &rest, &n, &longRest, &auto)
		default:
			t.saveCyclePartial(&work, &rest, &longEvery, &n, &auto)
		}
	case "cycleauto":
		t.mu.Lock()
		work, rest, longEvery, longRest := t.prefs.CycleWork, t.prefs.CycleRest, t.prefs.CycleLongEvery, t.prefs.CycleLongRest
		t.mu.Unlock()
		t.saveCyclePartial(&work, &rest, &longEvery, &longRest, boolPtr(val == "on" || val == "true" || val == "1"))
	case "schedule":
		// 调试用：--set schedule=09:00-12:00:cycle,12:00-13:30:break
		t.SaveSchedule(parseScheduleFlag(val))
	default:
		log.Printf("未知开关: %s", name)
	}
}

func boolPtr(v bool) *bool { return &v }

// parseScheduleFlag 解析 "HH:MM-HH:MM:cycle,HH:MM-HH:MM:break" 形式的课表
// （调试/自动化用，非法条目由 SaveSchedule 统一剔除）。
func parseScheduleFlag(s string) []CycleRule {
	var rules []CycleRule
	for _, part := range strings.Split(s, ",") {
		i := strings.LastIndex(part, ":") // 时间里也有冒号，取最后一个
		if i < 0 {
			continue
		}
		typ, times := part[i+1:], part[:i]
		se := strings.SplitN(times, "-", 2)
		if len(se) != 2 {
			continue
		}
		rules = append(rules, CycleRule{Start: strings.TrimSpace(se[0]), End: strings.TrimSpace(se[1]), Type: typ})
	}
	return rules
}

func main() {
	log.SetFlags(log.LstdFlags)

	for ext, typ := range map[string]string{
		".mp3":  "audio/mpeg",
		".wav":  "audio/wav",
		".ogg":  "audio/ogg",
		".m4a":  "audio/mp4",
		".flac": "audio/flac",
		".webm": "audio/webm",
	} {
		_ = mime.AddExtensionType(ext, typ)
	}

	web, err := fs.Sub(frontendFS, "frontend")
	if err != nil {
		log.Fatal(err)
	}
	mygo.SetFrontend(&combinedFS{web: web, soundsDirFn: soundsDir})
	mygo.BindAs("Timer", &app) // 绑定全局实例，窗口/偏好/菜单引用共享

	mygo.App.SetName("DesktopTimer")
	// 仅自动更新拉起的 --wait-restart 进程会重试拿锁等待旧进程退出；
	// 普通二次启动失败一次即完成参数转发并退出，不再重复转发。
	waitRestart := false
	for _, a := range os.Args[1:] {
		if a == "--wait-restart" {
			waitRestart = true
			break
		}
	}
	locked := mygo.App.RequestSingleInstanceLock()
	if !locked && waitRestart {
		for i := 0; i < 10 && !locked; i++ {
			time.Sleep(500 * time.Millisecond)
			locked = mygo.App.RequestSingleInstanceLock()
		}
	}
	if !locked {
		return // 已有实例在跑，静默退出
	}

	// 清理上次自动更新遗留的旧文件。若旧进程尚未完全退出（镜像文件仍被占用），
	// 删除会 Access denied——后台重试最多约 1 分钟，旧进程退出后即可删掉。
	// （注意：正在运行的实例自己就运行在 .old 镜像上时，文件无法删除，属正常。）
	if exe, err := os.Executable(); err == nil {
		old := exe + ".old"
		go func() {
			for i := 0; i < 30; i++ {
				err := os.Remove(old)
				if err == nil || os.IsNotExist(err) {
					return
				}
				time.Sleep(2 * time.Second)
			}
		}()
	}

	start, err := readPrefs()
	if err != nil && !os.IsNotExist(err) {
		log.Printf("read prefs: %v", err)
	}
	if err != nil {
		start = defaultPrefs()
	}
	app.mu.Lock()
	app.prefs = start
	app.mu.Unlock()

	// 第二实例把参数转发给第一实例后退出：
	//   --settings                 打开设置窗口
	//   --controls                 顶栏常显（调试）
	//   --update                   检查并应用更新（调试/自动化）
	//   --set k=v                  外部驱动开关/语言/铃声（调试/自动化）
	//   --shot <路径>              截取主窗口页面为 PNG
	//   --shot-settings <路径>     截取设置窗口页面为 PNG
	// 不带参数 = 把计时器叫到前台。
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		app.mu.Lock()
		win := app.win
		app.mu.Unlock()
		if win == nil {
			return
		}
		for i, a := range args {
			switch {
			case a == "--settings":
				app.openSettings()
			case a == "--controls":
				_ = win.Page().LoadURL("/#controls")
			case a == "--update":
				// 去抖：参数转发偶发重复，且 GitHub API 有速率限制
				if now := time.Now().UnixMilli(); now-atomic.LoadInt64(&lastAutoCheck) < 10_000 {
					break
				}
				atomic.StoreInt64(&lastAutoCheck, time.Now().UnixMilli())
				go app.updateNow()
			case a == "--set" && i+1 < len(args):
				app.applySetFlag(args[i+1])
			case a == "--shot" && i+1 < len(args):
				time.Sleep(500 * time.Millisecond) // 等页面按需重载
				if png, err := win.CapturePage(); err != nil {
					log.Printf("capture: %v", err)
				} else if err := os.WriteFile(args[i+1], png, 0o644); err != nil {
					log.Printf("write shot: %v", err)
				}
			case a == "--shot-settings" && i+1 < len(args):
				time.Sleep(500 * time.Millisecond)
				if sw := app.settings(); sw == nil {
					log.Printf("设置窗口未打开")
				} else if png, err := sw.CapturePage(); err != nil {
					log.Printf("capture settings: %v", err)
				} else if err := os.WriteFile(args[i+1], png, 0o644); err != nil {
					log.Printf("write shot: %v", err)
				}
			}
		}
		ensureWindowOnScreen(win)
		win.Show()
	})

	mygo.App.WhenReady(func() {
		createWindow(start)
		createTray(start)
		app.syncState() // 初始状态：托盘文案/勾选 + 推给前端，页面就绪后送达
		// 调试/测试：启动即检查更新（配合 TIMER_RELEASE_API 假更新源）
		if os.Getenv("TIMER_UPDATE_ON_START") == "1" {
			go app.updateNow()
		}
	})
	err = mygo.App.Run()
	// 正常退出后若有待安装的更新：换文件并重启新版本
	if err == nil && app.updatePending() {
		swapAndRestart()
	}
	if err != nil {
		log.Fatal(err)
	}
}

#![windows_subsystem = "windows"]
// P10 单次合成提醒。只有测量脚本可启动，退出时注销所有系统资源。
use std::{
    env,
    fs::OpenOptions,
    io::Write,
    mem::size_of,
    ptr::null_mut,
    time::{SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{Input::KeyboardAndMouse::*, Shell::*, WindowsAndMessaging::*},
};

fn record(event: &str) {
    let path = std::path::PathBuf::from(env::var_os("ARC_LAB_DIR").unwrap()).join("events.jsonl");
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    writeln!(
        log,
        r#"{{"time":{},"pid":{},"event":"{}"}}"#,
        ms,
        std::process::id(),
        event
    )
    .unwrap();
}

const TRAY: u32 = WM_APP + 1;
unsafe extern "system" fn handle(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_HOTKEY => {
            record("shortcut");
            // 只交出唤起任务。托盘、全局键和计时器仍属于此进程。
            KillTimer(hwnd, 2);
            if GetPropW(hwnd, windows_sys::w!("busy")).is_null() {
                SetPropW(hwnd, windows_sys::w!("busy"), 1usize as _);
                let handle = hwnd as usize;
                std::thread::spawn(move || {
                    let result = std::process::Command::new(
                        env::current_dir().unwrap().join("launcher.exe"),
                    )
                    .env("ARC_LAB_MODE", "child")
                    .status();
                    if !result.is_ok_and(|s| s.success()) {
                        record("error");
                    }
                    PostMessageW(handle as HWND, WM_APP + 2, 0, 0);
                });
            }
        }
        m if m == WM_APP + 2 => {
            RemovePropW(hwnd, windows_sys::w!("busy"));
            if !RemovePropW(hwnd, windows_sys::w!("done")).is_null() {
                PostQuitMessage(0);
            }
        }
        TRAY if l == WM_RBUTTONUP as isize => {
            let menu = CreatePopupMenu();
            AppendMenuW(menu, MF_STRING, 1, windows_sys::w!("Exit Arc Lab"));
            let mut p = POINT::default();
            GetCursorPos(&mut p);
            SetForegroundWindow(hwnd);
            let result = TrackPopupMenu(menu, TPM_RETURNCMD, p.x, p.y, 0, hwnd, null_mut());
            DestroyMenu(menu);
            if result == 1 {
                PostQuitMessage(0);
            }
        }
        WM_TIMER if w == 2 => {
            KillTimer(hwnd, 2);
            record("keypress");
            keybd_event(VK_F24 as u8, 0, 0, 0);
            keybd_event(VK_F24 as u8, 0, KEYEVENTF_KEYUP, 0);
        }
        WM_TIMER if w == 1 => {
            KillTimer(hwnd, w);
            record("reminder");
            if GetPropW(hwnd, windows_sys::w!("busy")).is_null() {
                PostQuitMessage(0);
            } else {
                SetPropW(hwnd, windows_sys::w!("done"), 1usize as _);
            }
        }
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}

fn main() {
    let Ok(duration) = env::var("ARC_LAB_DURATION") else {
        return;
    };
    let ms: u32 = duration.parse().unwrap();
    unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(handle),
            hInstance: GetModuleHandleW(null_mut()),
            lpszClassName: windows_sys::w!("ArcStandbyLab"),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&class), 0);
        let hwnd = CreateWindowExW(
            0,
            class.lpszClassName,
            class.lpszClassName,
            0,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            class.hInstance,
            null_mut(),
        );
        assert!(!hwnd.is_null());
        let mut icon = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd,
            uID: 1,
            uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
            hIcon: LoadIconW(null_mut(), IDI_APPLICATION),
            uCallbackMessage: TRAY,
            ..Default::default()
        };
        for (dest, unit) in icon.szTip.iter_mut().zip("Arc Lab".encode_utf16()) {
            *dest = unit;
        }
        let tray = Shell_NotifyIconW(NIM_ADD, &icon) != 0;
        let cold = env::var("ARC_LAB_MODE").as_deref() == Ok("cold");
        let key = if cold {
            RegisterHotKey(hwnd, 1, MOD_NOREPEAT, VK_F24 as u32) != 0
        } else {
            RegisterHotKey(hwnd, 1, MOD_CONTROL | MOD_ALT, VK_F9 as u32) != 0
        };
        if tray && key && SetTimer(hwnd, 1, ms, None) != 0 {
            record("ready");
            if cold {
                assert_ne!(SetTimer(hwnd, 2, 350, None), 0);
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }
        } else {
            record("error");
        }
        KillTimer(hwnd, 1);
        if key {
            UnregisterHotKey(hwnd, 1);
        }
        if tray {
            Shell_NotifyIconW(NIM_DELETE, &icon);
        }
        DestroyWindow(hwnd);
        UnregisterClassW(class.lpszClassName, class.hInstance);
        record("exit");
    }
}

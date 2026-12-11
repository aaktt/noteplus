#![windows_subsystem = "windows"]
mod app_icon;

use anyhow::{Context, Result, ensure};
use noteplus::store::Store;
use rfd::{FileDialog, MessageDialog, MessageLevel};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::windows::{WindowBuilderExtWindows, WindowExtWindows},
    window::{ResizeDirection, Window, WindowBuilder},
};
use wry::{
    MemoryUsageLevel, NewWindowResponse, RequestAsyncResponder, WebContext, WebViewBuilder, WebViewBuilderExtWindows,
    WebViewExtWindows, http::Response,
};

enum Work {
    Request(Value, Option<PathBuf>),
    Media(String, RequestAsyncResponder),
}
enum Message {
    Request(Value),
    Reply(Value),
}

fn main() {
    if let Err(e) = run() {
        MessageDialog::new()
            .set_title("note+")
            .set_level(MessageLevel::Error)
            .set_description(format!("Could not open note+.\n{e:#}"))
            .show();
    }
}

fn serve(responder: RequestAsyncResponder, path: &str, data: Cow<'static, [u8]>) {
    let mime = match path {
        "/" | "/index.html" => "text/html; charset=utf-8",
        "/app.js" => "text/javascript; charset=utf-8",
        "/app.css" => "text/css; charset=utf-8",
        "/inter.woff2" => "font/woff2",
        "/dusk.svg" | "/aurora.svg" | "/sand.svg" => "image/svg+xml",
        _ if data.starts_with(&[0x89, b'P', b'N', b'G']) => "image/png",
        _ if data.starts_with(&[0xff, 0xd8, 0xff]) => "image/jpeg",
        _ if data.get(4..8) == Some(b"ftyp") => "video/mp4",
        _ if data.starts_with(b"RIFF") => "image/webp",
        _ if data.starts_with(b"GIF8") => "image/gif",
        _ => "application/octet-stream",
    };
    responder.respond(Response::builder()
        .header("Content-Type",mime)
        .header("Content-Security-Policy","default-src 'none'; media-src blob:; connect-src 'self'; img-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'")
        .header("X-Content-Type-Options","nosniff").header("Cache-Control","no-store")
        .status(if data.is_empty(){404}else{200}).body(data).unwrap());
}

fn resource(path: &str) -> &'static [u8] {
    match path {
        "/" | "/index.html" => include_bytes!("../ui/index.html"),
        "/app.js" => include_bytes!("../ui/build/app.js"),
        "/app.css" => include_bytes!("../ui/app.css"),
        "/inter.woff2" => include_bytes!("../ui/build/inter.woff2"),
        "/dusk.svg" => include_bytes!("../ui/build/dusk.svg"),
        "/aurora.svg" => include_bytes!("../ui/aurora.svg"),
        "/sand.svg" => include_bytes!("../ui/sand.svg"),
        _ => b"",
    }
}

fn execute(db: &mut Store, req: &Value, file: Option<PathBuf>) -> Result<Value> {
    match (req["op"].as_str(), file) {
        (Some("backup"), Some(dst)) => {
            db.backup(&dst)?;
            Ok(json!(dst))
        }
        (Some("restore"), Some(src)) => Ok(json!(db.restore(&src)?)),
        (Some("download"), Some(dst)) => {
            let bytes = db.asset(
                req["id"].as_i64().context("Missing note")?,
                req["file"].as_i64().context("Missing file")?,
            )?;
            fs::write(dst, bytes)?;
            Ok(json!(true))
        }
        (Some("export"), Some(dst)) => {
            fs::write(dst, req["text"].as_str().context("Missing note text")?)?;
            Ok(json!(true))
        }
        _ => db.handle(req),
    }
}

fn reply(seq: &Value, result: Result<Value>) -> Value {
    match result {
        Ok(data) => json!({"seq":seq, "value":data}),
        Err(e) => json!({"seq":seq, "error":e.to_string()}),
    }
}

fn reserved_location(root: &Path, path: &Path) -> bool {
    // Resolve Windows directory aliases and case differences before allowing a file export.
    let root = root.canonicalize().unwrap_or_else(|_| root.to_owned());
    let target = path.canonicalize().unwrap_or_else(|_| path.to_owned());
    let folder = target.parent().and_then(|p| p.canonicalize().ok()).unwrap_or_default();
    let folder = folder.to_string_lossy().to_lowercase();
    let root = root.to_string_lossy().to_lowercase();
    let name = target.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    (folder == root && (name.starts_with("notebook.sqlite3") || name == "app-icon.ico"))
        || folder.starts_with(&format!("{root}\\webview"))
}

fn choose_path(win: &Window, req: &Value) -> Option<PathBuf> {
    let dialog = FileDialog::new().set_parent(win);
    match req["op"].as_str()? {
        "backup" => dialog
            .add_filter("note+ backup", &["noteplus"])
            .set_file_name("Notebook.noteplus")
            .save_file(),
        "restore" => dialog.add_filter("note+ backup", &["noteplus"]).pick_file(),
        _ => {
            let name = Path::new(req["name"].as_str().unwrap_or("Note.txt"))
                .file_name()?
                .to_str()?;
            let name = name.replace(['<', '>', ':', '"', '/', '\\', '|', '?', '*'], "_");
            dialog.set_file_name(name).save_file()
        }
    }
}

fn resize(win: &Window, edge: &str) {
    use ResizeDirection::*;
    let direction = match edge {
        "n" => North,
        "s" => South,
        "e" => East,
        "w" => West,
        "nw" => NorthWest,
        "ne" => NorthEast,
        "sw" => SouthWest,
        "se" => SouthEast,
        _ => return,
    };
    if !win.is_maximized() {
        let _ = win.drag_resize_window(direction);
    }
}

// A second launch brings the open notebook to the front instead of starting a second writer.
fn already_open() -> Result<bool> {
    use windows_sys::Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::CreateMutexW,
        UI::WindowsAndMessaging::{FindWindowW, IsIconic, SW_RESTORE, SetForegroundWindow, ShowWindow},
    };
    let encode = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let name = encode(&format!(
        "Local\\noteplus-notebook-{}",
        std::env::var("LOCALAPPDATA")?.replace('\\', "_")
    ));
    unsafe {
        // The process keeps the mutex handle until Windows reclaims it on exit.
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        ensure!(!handle.is_null(), "Could not acquire the notebook lock.");
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let hwnd = FindWindowW(std::ptr::null(), encode("note+").as_ptr());
            if !hwnd.is_null() {
                if IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                SetForegroundWindow(hwnd);
            }
            return Ok(true);
        }
    }
    Ok(false)
}

fn run() -> Result<()> {
    if already_open()? {
        return Ok(());
    }
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing LocalAppData")?).join("noteplus");
    fs::create_dir_all(&root)?;
    let mut db = Store::open(root.join("notebook.sqlite3"))?;
    let event_loop = EventLoopBuilder::<Message>::with_user_event().build();
    let sender = event_loop.create_proxy();
    let worker = sender.clone();
    let (jobs, rx) = mpsc::channel();
    thread::Builder::new().name("notebook".into()).spawn(move || {
        for job in rx {
            match job {
                Work::Request(req, file) => {
                    let result = execute(&mut db, &req, file);
                    let _ = worker.send_event(Message::Reply(reply(&req["seq"], result)));
                }
                Work::Media(path, responder) => {
                    serve(responder, &path, Cow::Owned(db.media(&path).unwrap_or_default()))
                }
            }
        }
    })?;
    let icon_path = root.join("app-icon.ico");
    let icons = app_icon::load(&icon_path)?;
    let mut builder = WindowBuilder::new()
        .with_title("note+")
        .with_background_color((32, 32, 38, 255))
        .with_decorations(false)
        .with_undecorated_shadow(true)
        .with_resizable(true)
        .with_window_icon(Some(icons.small))
        .with_taskbar_icon(Some(icons.large))
        .with_min_inner_size(LogicalSize::new(640.0, 440.0));
    if let Some(screen) = event_loop.primary_monitor() {
        let dpi = screen.scale_factor();
        let size = screen.size().to_logical::<f64>(dpi);
        let origin = screen.position().to_logical::<f64>(dpi);
        let w = (size.width * 0.90).clamp(640., 1320.);
        let h = (size.height * 0.85).clamp(440., 836.);
        builder = builder
            .with_inner_size(LogicalSize::new(w, h))
            .with_position(LogicalPosition::new(
                origin.x + (size.width - w) / 2.,
                origin.y + (size.height - h) * 0.38,
            ));
    }
    let window = builder.build(&event_loop)?;
    let media = jobs.clone();
    let mut ctx = WebContext::new(Some(root.join("WebView")));
    let view = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_background_color((32, 32, 38, 255))
        .with_devtools(false)
        .with_general_autofill_enabled(false)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_additional_browser_args(concat!(
            "--disable-background-networking --disable-sync ",
            "--disable-component-update --disable-extensions --no-first-run"
        ))
        .with_asynchronous_custom_protocol("noteplus".into(), move |_, request, responder| {
            let path = request.uri().path();
            if matches!(path, "/background" | "/poster") || path.starts_with("/media/") {
                let _ = media.send(Work::Media(path.into(), responder));
            } else {
                serve(responder, path, Cow::Borrowed(resource(path)));
            }
        })
        .with_navigation_handler(|url| {
            matches!(
                url.trim_end_matches('/'),
                "noteplus://localhost" | "http://noteplus.localhost"
            )
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_ipc_handler(move |request| {
            if let Ok(req) = serde_json::from_str(request.body()) {
                let _ = sender.send_event(Message::Request(req));
            }
        })
        .with_url("noteplus://localhost/")
        .build(&window)?;
    let mut ready = false;
    let mut closing = false;
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if !ready {
                    *flow = ControlFlow::Exit;
                } else if !closing {
                    closing = true;
                    let _ = view.evaluate_script("window.closeNotebook()");
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Focused(focused),
                ..
            } => {
                let _ = view.set_memory_usage_level(if focused {
                    MemoryUsageLevel::Normal
                } else {
                    MemoryUsageLevel::Low
                });
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                let code = format!(
                    "document.documentElement.classList.toggle('maximized',{});window.noteVisibility?.({})",
                    window.is_maximized(),
                    window.is_minimized()
                );
                let _ = view.evaluate_script(&code);
            }
            Event::UserEvent(Message::Request(req)) => {
                let op = req["op"].as_str().unwrap_or_default();
                match op {
                    "quit" => *flow = ControlFlow::Exit,
                    "cancelClose" => closing = false,
                    "minimize" => window.set_minimized(true),
                    "maximize" => window.set_maximized(!window.is_maximized()),
                    "drag" => {
                        let _ = window.drag_window();
                    }
                    "resize" => resize(&window, req["edge"].as_str().unwrap_or_default()),
                    "reveal" => {
                        let _ = std::process::Command::new("explorer.exe").arg(&root).spawn();
                    }
                    "getAppIcon" | "setAppIcon" | "saveShortcut" => {
                        let result = match op {
                            "getAppIcon" => Ok(json!(app_icon::preview(&icon_path))),
                            "setAppIcon" => app_icon::save(&icon_path, &req["data"]).map(|icons| {
                                window.set_window_icon(Some(icons.small));
                                window.set_taskbar_icon(Some(icons.large));
                                Value::Null
                            }),
                            _ => app_icon::choose_shortcut(&window, &icon_path).map(Value::Bool),
                        };
                        let response = reply(&req["seq"], result);
                        let _ = view.evaluate_script(&format!("window.receive({response})"));
                    }
                    "backup" | "restore" | "download" | "export" => {
                        if let Some(file) = choose_path(&window, &req) {
                            if reserved_location(&root, &file) {
                                let rejected = json!({
                                    "seq": req["seq"],
                                    "error": "Choose a location outside the live notebook."
                                });
                                let _ = view.evaluate_script(&format!("window.receive({rejected})"));
                            } else {
                                let _ = jobs.send(Work::Request(req, Some(file)));
                            }
                        } else {
                            let _ = view
                                .evaluate_script(&format!("window.receive({})", reply(&req["seq"], Ok(Value::Null))));
                        }
                    }
                    _ => {
                        ready = true;
                        let _ = jobs.send(Work::Request(req, None));
                    }
                }
            }
            Event::UserEvent(Message::Reply(response)) => {
                let _ = view.evaluate_script(&format!("window.receive({response})"));
            }
            _ => {}
        }
    })
}

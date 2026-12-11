use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::{fs, io::Write, path::Path};
use tao::{dpi::PhysicalSize, platform::windows::IconExtWindows, window::Icon};
use windows::{
    Win32::{
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile},
        UI::Shell::{IShellLinkW, SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify, ShellLink},
    },
    core::{HSTRING, Interface},
};

const BLANK: &[u8] = include_bytes!("../ui/build/icon.ico");
const MAX_BYTES: usize = 512 * 1024;

pub struct Icons {
    pub small: Icon,
    pub large: Icon,
}

fn from_file(path: &Path) -> Result<Icons> {
    let read = |size| Icon::from_path(path, Some(PhysicalSize::new(size, size)));
    Ok(Icons {
        small: read(32)?,
        large: read(256)?,
    })
}

// Explicit transparent icons keep Windows from substituting a stock icon.
pub fn load(path: &Path) -> Result<Icons> {
    if path.is_file()
        && let Ok(icons) = from_file(path)
    {
        return Ok(icons);
    }
    let read = |size| Icon::from_resource(1, Some(PhysicalSize::new(size, size)));
    Ok(Icons {
        small: read(32)?,
        large: read(256)?,
    })
}

pub fn preview(path: &Path) -> Option<String> {
    if fs::metadata(path).ok()?.len() > MAX_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    (bytes != BLANK && bytes.starts_with(&[0, 0, 1, 0])).then(|| STANDARD.encode(bytes))
}

pub fn save(path: &Path, data: &Value) -> Result<Icons> {
    // The webview rasterizes the source. Save only the small multi-size ICO.
    // The same path also backs any shortcuts the user chose to create.
    let bytes = match data {
        Value::Null => BLANK.to_vec(),
        Value::String(encoded) if encoded.len() <= MAX_BYTES.div_ceil(3) * 4 => {
            STANDARD.decode(encoded).context("Invalid icon data.")?
        }
        _ => anyhow::bail!("Invalid icon size."),
    };
    ensure!(
        bytes.len() <= MAX_BYTES && bytes.starts_with(&[0, 0, 1, 0]),
        "Invalid Windows icon."
    );
    // Load both native handles before replacing a working icon.
    let temp = path.with_file_name(format!("app-icon-{}.tmp.ico", std::process::id()));
    let mut file = fs::File::create_new(&temp)?;
    let result = (|| -> Result<Icons> {
        file.write_all(&bytes)?;
        drop(file);
        let icons = from_file(&temp).context("Windows couldn't load this icon.")?;
        fs::rename(&temp, path)?;
        Ok(icons)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    let icons = result?;
    let name = HSTRING::from(path.as_os_str());
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM,
            SHCNF_PATHW,
            Some(name.as_ptr().cast()),
            None,
        );
    }
    Ok(icons)
}

pub fn choose_shortcut(window: &tao::window::Window, icon: &Path) -> Result<bool> {
    let Some(file) = rfd::FileDialog::new()
        .set_parent(window)
        .set_title("Save a note+ shortcut")
        .add_filter("Windows shortcut", &["lnk"])
        .set_file_name("note+.lnk")
        .save_file()
    else {
        return Ok(false);
    };
    save_shortcut(&file, icon)?;
    Ok(true)
}

fn save_shortcut(file: &Path, icon: &Path) -> Result<()> {
    ensure!(
        file.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk")),
        "Choose a .lnk file."
    );
    let exe = std::env::current_exe()?;
    // Tao and WebView2 already run in a COM apartment on the UI thread.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(exe.as_os_str()))?;
        link.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
        link.cast::<IPersistFile>()?
            .Save(&HSTRING::from(file.as_os_str()), true)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, STGM_READ,
    };

    #[test]
    fn shortcut_uses_the_local_icon_file() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("noteplus-icon-test-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let icon = dir.join("app-icon.ico");
        let shortcut = dir.join("note+.lnk");
        fs::write(&icon, BLANK)?;
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            {
                save_shortcut(&shortcut, &icon)?;
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                link.cast::<IPersistFile>()?
                    .Load(&HSTRING::from(shortcut.as_os_str()), STGM_READ)?;
                let mut path = [0; 1024];
                let mut index = -1;
                link.GetIconLocation(&mut path, &mut index)?;
                assert_eq!(index, 0);
                let len = path.iter().position(|v| *v == 0).unwrap();
                assert_eq!(String::from_utf16(&path[..len])?, icon.to_string_lossy());
            }
            CoUninitialize();
        }
        fs::remove_file(shortcut)?;
        fs::remove_file(icon)?;
        fs::remove_dir(dir)?;
        Ok(())
    }
}

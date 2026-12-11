# note+

A local notebook for Windows x64. Write rich text and checklists, pin notes, organise them in folders, and search by text or tag. Drop images and files into a note to keep a local copy. Each attachment can be up to 32 MB.

## Install on Windows

**[Download note+ for Windows x64 (.exe)](https://github.com/aaktt/noteplus/releases/latest/download/noteplus-setup.exe)**

Open `noteplus-setup.exe` and click **Install**. Setup adds note+ to the Start menu and opens it when finished. Tick **Create a desktop shortcut** if you want one. Setup downloads Microsoft WebView2 only if it’s missing.

Prefer a portable copy? [Download the ZIP](https://github.com/aaktt/noteplus/releases/latest/download/noteplus-windows-x64.zip), extract the whole folder, then open `noteplus.exe`. Keep the DLL beside it.

Start typing as soon as the window opens. The cursor starts in the body of a blank note. If you leave that note untouched, note+ reuses it on the next launch.

The Windows icon starts blank. Under **Settings → Appearance → App icon**, choose an image or an ICO file. The running app and Alt+Tab update immediately. Use **Save shortcut** to put a matching shortcut on your desktop. The executable keeps its transparent icon. Use **×** beside the image to clear your choice.

Your icon lives in `%LOCALAPPDATA%\noteplus\app-icon.ico` on this PC, separate from notebook backups. The original picture can be moved or deleted.

Open **Settings → Appearance** to pick a local picture, animated GIF, animated WebP, muted H.264 MP4 or solid colour. Animations up to 48 MB keep their original frames and timing. Use **Play** and **Pause** to control motion, or adjust shade, blur, position, accent colour and text size. Backgrounds live in each user's notebook and travel with its backups. The app package contains only the built-in themes.

| Shortcut | Action |
| --- | --- |
| Ctrl + N | Create a note |
| Ctrl + K | Search |
| Ctrl + S | Save immediately |
| Ctrl + , | Open settings |
| F11 | Toggle focus mode |

## Keep your notes

The app autosaves to `%LOCALAPPDATA%\noteplus\notebook.sqlite3` for the current Windows user. The installed and portable versions share this notebook. Uninstalling note+ keeps your data on this PC. To move your notes to another computer, use a backup.

1. Open **Settings → Local data → Save a backup** and choose a new `.noteplus` filename. Store a copy on a separate drive.
2. On the destination PC, choose **Settings → Local data → Restore backup**. This replaces the current notebook. The app first saves a copy of it in the local notebook folder.

Backups include your files, preferences and custom background.

## Private notes

Use the lock icon next to the pin. Pick a password and save the recovery key somewhere private. Locking encrypts the title, body, tags and attachments, and leaves the folder, dates and note number visible. Select the lock icon again to close an unlocked note. Switching notes also locks it.

Use **Reset password** on a locked note with your current password or recovery key. Set a new password and save the replacement key. Losing both credentials means the note cannot be recovered. Older backups keep the credentials and contents they had when created, including any copies made before you locked the note.

## Build from source

Use Windows x64, Node.js 24 with npm, Rust 1.92 or newer and a matching native build toolkit. For the MSVC Rust target, install Visual Studio C++ Build Tools and the Windows SDK. For GNU, add a matching MinGW-w64 toolchain with GCC, `ar` and `windres` to your PATH.

From the project root, run these commands in PowerShell.

```powershell
npm.cmd ci
npm.cmd run desktop
```

This bundles the editor, font, icons and artwork locally, compiles the Rust app, and creates `dist\noteplus\noteplus.exe` and `dist\noteplus-windows-x64.zip`. For development, run `npm.cmd run build` after changing the interface and before building with Cargo. Run `cargo test --release` for the Rust tests.

To package the same files as an installer, install [NSIS 3](https://nsis.sourceforge.io/Download) and run `.\scripts\build-installer.ps1` in PowerShell after the desktop build. The script verifies the Microsoft signature on the [WebView2 bootstrapper](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) and creates `dist\noteplus-setup.exe`. Use `-MakeNSIS` to specify the compiler path or `-WebView2Setup` to supply a local bootstrapper.

Rust handles the native window and local SQLite database. Tao and Wry host the Tiptap editor in WebView2. Third-party notices and the Inter font licence accompany the packaged executable.

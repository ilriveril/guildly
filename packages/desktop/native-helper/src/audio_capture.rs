//! Lightweight Windows WASAPI Process Loopback Audio Capture helper for Guildly Desktop.
//!
//! Captures 48 kHz, stereo, 32-bit IEEE float PCM audio isolated to a single application's
//! process tree (when sharing a window or targeting an app) OR all system audio excluding
//! Guildly's own process tree (when sharing a full display without picking a specific app).
//!
//! Protocol:
//!   stderr:
//!     - `READY 48000 2 <pid>\n` once WASAPI process loopback is active and capturing.
//!     - `SELF_WINDOW\n` (exit code 3) if the target HWND belongs to `--self-pid`'s process tree.
//!     - `ERROR <message>\n` (non-zero exit) on failure or unsupported Windows build (< 20348).
//!   stdout:
//!     - Raw interleaved 32-bit little-endian IEEE float stereo PCM frames (8 bytes / frame).
//!   stdin:
//!     - Closing stdin (EOF) immediately stops capture and exits cleanly.

#[cfg(not(windows))]
fn main() {
    eprintln!("ERROR Windows WASAPI process loopback is only supported on Windows.");
    std::process::exit(1);
}

#[cfg(windows)]
fn main() {
    win_impl::run();
}

#[cfg(windows)]
mod win_impl {
    use std::ffi::c_void;
    use std::io::{self, Read, Write};
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicI32, AtomicPtr, AtomicU32, Ordering};
    use std::thread;

    const S_OK: i32 = 0;
    const E_NOINTERFACE: i32 = -2147467262i32; // 0x80004002
    const E_POINTER: i32 = -2147467261i32; // 0x80004003
    const E_FAIL: i32 = -2147467259i32; // 0x80004005

    const COINIT_MULTITHREADED: u32 = 0x0;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 0x0000_0102;

    const VT_BLOB: u16 = 65;
    const AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK: u32 = 1;
    const PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE: u32 = 0;
    const PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE: u32 = 1;

    const AUDCLNT_SHAREMODE_SHARED: u32 = 0;
    const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
    const AUDCLNT_STREAMFLAGS_EVENTCALLBACK: u32 = 0x0004_0000;
    const AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: u32 = 0x8000_0000;
    const AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: u32 = 0x0800_0000;
    const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x0000_0002;

    const WAVE_FORMAT_PCM: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SPEAKER_FRONT_LEFT_RIGHT: u32 = 0x3;

    const SAMPLE_RATE: u32 = 48_000;
    const CHANNELS: u16 = 2;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;

    #[repr(C)]
    #[derive(Copy, Clone, PartialEq, Eq)]
    struct Guid {
        d1: u32,
        d2: u16,
        d3: u16,
        d4: [u8; 8],
    }

    const IID_IUNKNOWN: Guid = Guid {
        d1: 0x0000_0000,
        d2: 0x0000,
        d3: 0x0000,
        d4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
    };

    const IID_IAGILEOBJECT: Guid = Guid {
        d1: 0x94EA_2B94,
        d2: 0xE9CC,
        d3: 0x49E0,
        d4: [0xC0, 0xFF, 0xEE, 0x64, 0xCA, 0x8F, 0x5B, 0x90],
    };

    const IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER: Guid = Guid {
        d1: 0x41D9_49AB,
        d2: 0x9862,
        d3: 0x444A,
        d4: [0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB],
    };

    const IID_IAUDIO_CLIENT: Guid = Guid {
        d1: 0x1CB9_AD4C,
        d2: 0xDBFA,
        d3: 0x4C32,
        d4: [0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2],
    };

    const IID_IAUDIO_CAPTURE_CLIENT: Guid = Guid {
        d1: 0xC8AD_BD64,
        d2: 0xE71E,
        d3: 0x48A0,
        d4: [0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17],
    };

    const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: Guid = Guid {
        d1: 0x0000_0003,
        d2: 0x0000,
        d3: 0x0010,
        d4: [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
    };

    #[repr(C)]
    struct AudioClientProcessLoopbackParams {
        target_process_id: u32,
        process_loopback_mode: u32,
    }

    #[repr(C)]
    struct AudioClientActivationParams {
        activation_type: u32,
        process_loopback_params: AudioClientProcessLoopbackParams,
    }

    #[repr(C)]
    struct Blob {
        cb_size: u32,
        p_blob_data: *mut u8,
    }

    #[repr(C)]
    struct PropVariantBlob {
        vt: u16,
        w_reserved1: u16,
        w_reserved2: u16,
        w_reserved3: u16,
        blob: Blob,
    }

    #[repr(C, packed)]
    struct WaveFormatEx {
        w_format_tag: u16,
        n_channels: u16,
        n_samples_per_sec: u32,
        n_avg_bytes_per_sec: u32,
        n_block_align: u16,
        w_bits_per_sample: u16,
        cb_size: u16,
    }

    #[repr(C, packed)]
    struct WaveFormatExtensible {
        format: WaveFormatEx,
        w_valid_bits_per_sample: u16,
        dw_channel_mask: u32,
        sub_format: Guid,
    }

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    // COM Vtables
    #[repr(C)]
    struct IUnknownVtbl {
        query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct IActivateAudioInterfaceAsyncOperationVtbl {
        base: IUnknownVtbl,
        get_activate_result: unsafe extern "system" fn(
            *mut c_void,
            *mut i32,
            *mut *mut c_void,
        ) -> i32,
    }

    #[repr(C)]
    struct IActivateAudioInterfaceCompletionHandlerVtbl {
        base: IUnknownVtbl,
        activate_completed: unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32,
    }

    #[repr(C)]
    struct IAudioClientVtbl {
        base: IUnknownVtbl,
        initialize: unsafe extern "system" fn(
            *mut c_void,
            u32,
            u32,
            i64,
            i64,
            *const c_void,
            *const Guid,
        ) -> i32,
        get_buffer_size: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
        get_stream_latency: unsafe extern "system" fn(*mut c_void, *mut i64) -> i32,
        get_current_padding: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
        is_format_supported: unsafe extern "system" fn(
            *mut c_void,
            u32,
            *const c_void,
            *mut *mut c_void,
        ) -> i32,
        get_mix_format: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32,
        get_device_period: unsafe extern "system" fn(*mut c_void, *mut i64, *mut i64) -> i32,
        start: unsafe extern "system" fn(*mut c_void) -> i32,
        stop: unsafe extern "system" fn(*mut c_void) -> i32,
        reset: unsafe extern "system" fn(*mut c_void) -> i32,
        set_event_handle: unsafe extern "system" fn(*mut c_void, *mut c_void) -> i32,
        get_service: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32,
    }

    #[repr(C)]
    struct IAudioCaptureClientVtbl {
        base: IUnknownVtbl,
        get_buffer: unsafe extern "system" fn(
            *mut c_void,
            *mut *mut u8,
            *mut u32,
            *mut u32,
            *mut u64,
            *mut u64,
        ) -> i32,
        release_buffer: unsafe extern "system" fn(*mut c_void, u32) -> i32,
        get_next_packet_size: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_coinit: u32) -> i32;
        fn CoUninitialize();
    }

    #[link(name = "mmdevapi")]
    extern "system" {
        fn ActivateAudioInterfaceAsync(
            device_interface_path: *const u16,
            riid: *const Guid,
            activation_params: *const PropVariantBlob,
            completion_handler: *mut c_void,
            activation_operation: *mut *mut c_void,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
        fn EnumChildWindows(
            hwnd_parent: isize,
            lp_enum_func: unsafe extern "system" fn(isize, isize) -> i32,
            lparam: isize,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            lp_event_attributes: *mut c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn SetEvent(h_event: *mut c_void) -> i32;
        fn WaitForSingleObject(h_handle: *mut c_void, dw_milliseconds: u32) -> u32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(
            h_process: *mut c_void,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
    }

    unsafe fn com_release(obj: *mut c_void) {
        if !obj.is_null() {
            let vtbl = *(obj as *const *const IUnknownVtbl);
            ((*vtbl).release)(obj);
        }
    }

    // Custom COM object implementing IActivateAudioInterfaceCompletionHandler + IAgileObject
    #[repr(C)]
    struct CompletionHandler {
        vtbl: *const IActivateAudioInterfaceCompletionHandlerVtbl,
        ref_count: AtomicU32,
        done_event: *mut c_void,
        activate_hr: AtomicI32,
        audio_client: AtomicPtr<c_void>,
    }

    static HANDLER_VTBL: IActivateAudioInterfaceCompletionHandlerVtbl =
        IActivateAudioInterfaceCompletionHandlerVtbl {
            base: IUnknownVtbl {
                query_interface: handler_qi,
                add_ref: handler_add_ref,
                release: handler_release,
            },
            activate_completed: handler_activate_completed,
        };

    unsafe extern "system" fn handler_qi(
        this: *mut c_void,
        riid: *const Guid,
        ppv: *mut *mut c_void,
    ) -> i32 {
        if ppv.is_null() {
            return E_POINTER;
        }
        if !riid.is_null() {
            let id = *riid;
            if id == IID_IUNKNOWN
                || id == IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER
                || id == IID_IAGILEOBJECT
            {
                *ppv = this;
                handler_add_ref(this);
                return S_OK;
            }
        }
        *ppv = null_mut();
        E_NOINTERFACE
    }

    unsafe extern "system" fn handler_add_ref(this: *mut c_void) -> u32 {
        let handler = &*(this as *const CompletionHandler);
        handler.ref_count.fetch_add(1, Ordering::Relaxed) + 1
    }

    unsafe extern "system" fn handler_release(this: *mut c_void) -> u32 {
        let handler = &*(this as *const CompletionHandler);
        let prev = handler.ref_count.fetch_sub(1, Ordering::Release);
        if prev == 1 {
            std::sync::atomic::fence(Ordering::Acquire);
            let boxed = Box::from_raw(this as *mut CompletionHandler);
            let client = boxed.audio_client.swap(null_mut(), Ordering::AcqRel);
            com_release(client);
            drop(boxed);
            return 0;
        }
        prev - 1
    }

    unsafe extern "system" fn handler_activate_completed(
        this: *mut c_void,
        operation: *mut c_void,
    ) -> i32 {
        let handler = &*(this as *const CompletionHandler);
        let mut hr_result: i32 = E_FAIL;
        let mut activated_unknown: *mut c_void = null_mut();

        if !operation.is_null() {
            let op_vtbl = *(operation as *const *const IActivateAudioInterfaceAsyncOperationVtbl);
            let hr_get = ((*op_vtbl).get_activate_result)(
                operation,
                &mut hr_result,
                &mut activated_unknown,
            );
            if hr_get >= 0 && hr_result >= 0 && !activated_unknown.is_null() {
                let mut client_ptr: *mut c_void = null_mut();
                let unk_vtbl = *(activated_unknown as *const *const IUnknownVtbl);
                let hr_qi = ((*unk_vtbl).query_interface)(
                    activated_unknown,
                    &IID_IAUDIO_CLIENT,
                    &mut client_ptr,
                );
                com_release(activated_unknown);
                if hr_qi >= 0 && !client_ptr.is_null() {
                    handler.audio_client.store(client_ptr, Ordering::Release);
                    handler.activate_hr.store(S_OK, Ordering::Release);
                } else {
                    handler.activate_hr.store(hr_qi, Ordering::Release);
                }
            } else {
                com_release(activated_unknown);
                let err = if hr_get < 0 { hr_get } else { hr_result };
                handler.activate_hr.store(err, Ordering::Release);
            }
        } else {
            handler.activate_hr.store(E_FAIL, Ordering::Release);
        }

        SetEvent(handler.done_event);
        S_OK
    }

    fn query_process_exe_lowercase(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = [0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return None;
            }
            let path = String::from_utf16_lossy(&buf[..size as usize]);
            Some(path.to_ascii_lowercase())
        }
    }

    struct UwpSearchCtx {
        host_pid: u32,
        found_pid: u32,
    }

    unsafe extern "system" fn enum_uwp_child(hwnd: isize, lparam: isize) -> i32 {
        let ctx = &mut *(lparam as *mut UwpSearchCtx);
        let mut child_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut child_pid);
        if child_pid != 0 && child_pid != ctx.host_pid {
            ctx.found_pid = child_pid;
            return 0; // stop enumerating
        }
        1
    }

    fn resolve_hwnd_pid(hwnd: isize) -> Option<u32> {
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if pid == 0 {
            return None;
        }
        // Handle UWP / Microsoft Store apps hosted inside ApplicationFrameHost.exe
        if let Some(exe) = query_process_exe_lowercase(pid) {
            if exe.ends_with("\\applicationframehost.exe") {
                let mut ctx = UwpSearchCtx {
                    host_pid: pid,
                    found_pid: 0,
                };
                unsafe {
                    EnumChildWindows(hwnd, enum_uwp_child, &mut ctx as *mut UwpSearchCtx as isize);
                }
                if ctx.found_pid != 0 {
                    return Some(ctx.found_pid);
                }
            }
        }
        Some(pid)
    }

    fn is_pid_in_tree(pid: u32, root_pid: u32) -> bool {
        if pid == 0 || root_pid == 0 {
            return false;
        }
        if pid == root_pid {
            return true;
        }
        let mut parent_map = Vec::<(u32, u32)>::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap.is_null() || (snap as isize) == INVALID_HANDLE_VALUE {
                return false;
            }
            let mut entry: ProcessEntry32W = zeroed();
            entry.dw_size = size_of::<ProcessEntry32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    parent_map.push((entry.th32_process_id, entry.th32_parent_process_id));
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }

        let mut cur = pid;
        for _ in 0..32 {
            if cur == root_pid {
                return true;
            }
            match parent_map.iter().find(|&&(p, _)| p == cur) {
                Some(&(_, ppid)) if ppid != 0 && ppid != cur => cur = ppid,
                _ => break,
            }
        }
        false
    }

    #[derive(Copy, Clone)]
    enum SampleFormat {
        Float32,
        Pcm16,
    }

    unsafe fn try_init_audio_client(
        audio_client: *mut c_void,
    ) -> Result<SampleFormat, i32> {
        let ac_vtbl = *(audio_client as *const *const IAudioClientVtbl);

        let wfx_float = WaveFormatEx {
            w_format_tag: WAVE_FORMAT_IEEE_FLOAT,
            n_channels: CHANNELS,
            n_samples_per_sec: SAMPLE_RATE,
            n_avg_bytes_per_sec: SAMPLE_RATE * (CHANNELS as u32) * 4,
            n_block_align: CHANNELS * 4,
            w_bits_per_sample: 32,
            cb_size: 0,
        };

        let wfx_ext = WaveFormatExtensible {
            format: WaveFormatEx {
                w_format_tag: WAVE_FORMAT_EXTENSIBLE,
                n_channels: CHANNELS,
                n_samples_per_sec: SAMPLE_RATE,
                n_avg_bytes_per_sec: SAMPLE_RATE * (CHANNELS as u32) * 4,
                n_block_align: CHANNELS * 4,
                w_bits_per_sample: 32,
                cb_size: 22,
            },
            w_valid_bits_per_sample: 32,
            dw_channel_mask: SPEAKER_FRONT_LEFT_RIGHT,
            sub_format: KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
        };

        let wfx_pcm16 = WaveFormatEx {
            w_format_tag: WAVE_FORMAT_PCM,
            n_channels: CHANNELS,
            n_samples_per_sec: SAMPLE_RATE,
            n_avg_bytes_per_sec: SAMPLE_RATE * (CHANNELS as u32) * 2,
            n_block_align: CHANNELS * 2,
            w_bits_per_sample: 16,
            cb_size: 0,
        };

        let base_flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
        let auto_flags = base_flags
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

        let attempts: [(*const c_void, u32, SampleFormat); 6] = [
            (&wfx_float as *const _ as *const c_void, base_flags, SampleFormat::Float32),
            (&wfx_ext as *const _ as *const c_void, base_flags, SampleFormat::Float32),
            (&wfx_float as *const _ as *const c_void, auto_flags, SampleFormat::Float32),
            (&wfx_ext as *const _ as *const c_void, auto_flags, SampleFormat::Float32),
            (&wfx_pcm16 as *const _ as *const c_void, base_flags, SampleFormat::Pcm16),
            (&wfx_pcm16 as *const _ as *const c_void, auto_flags, SampleFormat::Pcm16),
        ];

        let mut last_hr = E_FAIL;
        for (fmt_ptr, flags, sample_fmt) in attempts {
            let hr = ((*ac_vtbl).initialize)(
                audio_client,
                AUDCLNT_SHAREMODE_SHARED,
                flags,
                0,
                0,
                fmt_ptr,
                null(),
            );
            if hr >= 0 {
                return Ok(sample_fmt);
            }
            last_hr = hr;
        }
        Err(last_hr)
    }

    enum CaptureTarget {
        IncludeHwnd(isize),
        IncludePid(u32),
        ExcludePid(u32),
    }

    pub fn run() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let mut target: Option<CaptureTarget> = None;
        let mut self_pid: u32 = 0;

        let mut i = 0;
        while i < args.len() {
            match args[i].as_str() {
                "--include-hwnd" => {
                    if let Some(val) = args.get(i + 1).and_then(|s| s.parse::<isize>().ok()) {
                        target = Some(CaptureTarget::IncludeHwnd(val));
                        i += 2;
                        continue;
                    }
                }
                "--include-pid" => {
                    if let Some(val) = args.get(i + 1).and_then(|s| s.parse::<u32>().ok()) {
                        target = Some(CaptureTarget::IncludePid(val));
                        i += 2;
                        continue;
                    }
                }
                "--exclude-pid" => {
                    if let Some(val) = args.get(i + 1).and_then(|s| s.parse::<u32>().ok()) {
                        target = Some(CaptureTarget::ExcludePid(val));
                        i += 2;
                        continue;
                    }
                }
                "--self-pid" => {
                    if let Some(val) = args.get(i + 1).and_then(|s| s.parse::<u32>().ok()) {
                        self_pid = val;
                        i += 2;
                        continue;
                    }
                }
                _ => {}
            }
            i += 1;
        }

        let (target_pid, loopback_mode) = match target {
            Some(CaptureTarget::IncludeHwnd(hwnd)) => {
                let Some(pid) = resolve_hwnd_pid(hwnd) else {
                    eprintln!("ERROR Could not resolve process ID for window handle {}", hwnd);
                    std::process::exit(2);
                };
                if self_pid != 0 && is_pid_in_tree(pid, self_pid) {
                    eprintln!("SELF_WINDOW");
                    std::process::exit(3);
                }
                (pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE)
            }
            Some(CaptureTarget::IncludePid(pid)) => {
                if self_pid != 0 && is_pid_in_tree(pid, self_pid) {
                    eprintln!("SELF_WINDOW");
                    std::process::exit(3);
                }
                (pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE)
            }
            Some(CaptureTarget::ExcludePid(pid)) => {
                (pid, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE)
            }
            None => {
                eprintln!("ERROR Usage: guildly-audio-helper (--include-hwnd <hwnd> | --include-pid <pid> | --exclude-pid <pid>) [--self-pid <pid>]");
                std::process::exit(2);
            }
        };

        static RUNNING: AtomicBool = AtomicBool::new(true);

        // Exit immediately if parent process closes stdin or terminates.
        thread::spawn(|| {
            let mut stdin = io::stdin();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        RUNNING.store(false, Ordering::Release);
                        break;
                    }
                    Ok(_) => {}
                }
            }
        });

        unsafe {
            let hr_co = CoInitializeEx(null_mut(), COINIT_MULTITHREADED);
            if hr_co < 0 {
                eprintln!("ERROR CoInitializeEx failed: 0x{:08X}", hr_co as u32);
                std::process::exit(1);
            }

            let done_event = CreateEventW(null_mut(), 0, 0, null());
            if done_event.is_null() {
                CoUninitialize();
                eprintln!("ERROR CreateEventW(done) failed");
                std::process::exit(1);
            }

            let handler = Box::into_raw(Box::new(CompletionHandler {
                vtbl: &HANDLER_VTBL,
                ref_count: AtomicU32::new(1),
                done_event,
                activate_hr: AtomicI32::new(E_FAIL),
                audio_client: AtomicPtr::new(null_mut()),
            }));

            let mut activation_params = AudioClientActivationParams {
                activation_type: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                process_loopback_params: AudioClientProcessLoopbackParams {
                    target_process_id: target_pid,
                    process_loopback_mode: loopback_mode,
                },
            };

            let prop_var = PropVariantBlob {
                vt: VT_BLOB,
                w_reserved1: 0,
                w_reserved2: 0,
                w_reserved3: 0,
                blob: Blob {
                    cb_size: size_of::<AudioClientActivationParams>() as u32,
                    p_blob_data: &mut activation_params as *mut _ as *mut u8,
                },
            };

            let device_id: Vec<u16> = "VAD\\Process_Loopback\0".encode_utf16().collect();
            let mut async_op: *mut c_void = null_mut();

            let hr_act = ActivateAudioInterfaceAsync(
                device_id.as_ptr(),
                &IID_IAUDIO_CLIENT,
                &prop_var,
                handler as *mut c_void,
                &mut async_op,
            );

            if hr_act < 0 {
                handler_release(handler as *mut c_void);
                CloseHandle(done_event);
                CoUninitialize();
                eprintln!(
                    "ERROR ActivateAudioInterfaceAsync failed: 0x{:08X} (Windows 10 Build 20348+ required)",
                    hr_act as u32
                );
                std::process::exit(4);
            }

            let wait_res = WaitForSingleObject(done_event, 5000);
            com_release(async_op);

            if wait_res != WAIT_OBJECT_0 {
                handler_release(handler as *mut c_void);
                CloseHandle(done_event);
                CoUninitialize();
                eprintln!("ERROR Timed out waiting for WASAPI process loopback activation");
                std::process::exit(4);
            }

            let activate_hr = (*handler).activate_hr.load(Ordering::Acquire);
            let audio_client = (*handler).audio_client.swap(null_mut(), Ordering::AcqRel);
            handler_release(handler as *mut c_void);
            CloseHandle(done_event);

            if activate_hr < 0 || audio_client.is_null() {
                com_release(audio_client);
                CoUninitialize();
                eprintln!("ERROR WASAPI process loopback activation failed: 0x{:08X}", activate_hr as u32);
                std::process::exit(4);
            }

            let sample_format = match try_init_audio_client(audio_client) {
                Ok(fmt) => fmt,
                Err(hr) => {
                    com_release(audio_client);
                    CoUninitialize();
                    eprintln!("ERROR IAudioClient::Initialize failed: 0x{:08X}", hr as u32);
                    std::process::exit(5);
                }
            };

            let sample_event = CreateEventW(null_mut(), 0, 0, null());
            if sample_event.is_null() {
                com_release(audio_client);
                CoUninitialize();
                eprintln!("ERROR CreateEventW(sample) failed");
                std::process::exit(5);
            }

            let ac_vtbl = *(audio_client as *const *const IAudioClientVtbl);
            let hr_ev = ((*ac_vtbl).set_event_handle)(audio_client, sample_event);
            if hr_ev < 0 {
                CloseHandle(sample_event);
                com_release(audio_client);
                CoUninitialize();
                eprintln!("ERROR IAudioClient::SetEventHandle failed: 0x{:08X}", hr_ev as u32);
                std::process::exit(5);
            }

            let mut capture_client: *mut c_void = null_mut();
            let hr_svc = ((*ac_vtbl).get_service)(
                audio_client,
                &IID_IAUDIO_CAPTURE_CLIENT,
                &mut capture_client,
            );
            if hr_svc < 0 || capture_client.is_null() {
                CloseHandle(sample_event);
                com_release(audio_client);
                CoUninitialize();
                eprintln!("ERROR IAudioClient::GetService failed: 0x{:08X}", hr_svc as u32);
                std::process::exit(5);
            }

            let hr_start = ((*ac_vtbl).start)(audio_client);
            if hr_start < 0 {
                com_release(capture_client);
                CloseHandle(sample_event);
                com_release(audio_client);
                CoUninitialize();
                eprintln!("ERROR IAudioClient::Start failed: 0x{:08X}", hr_start as u32);
                std::process::exit(5);
            }

            // Signal Electron main process that isolated audio capture is live!
            eprintln!("READY {} {} {}", SAMPLE_RATE, CHANNELS, target_pid);
            let _ = io::stderr().flush();

            let cap_vtbl = *(capture_client as *const *const IAudioCaptureClientVtbl);
            let mut stdout = io::stdout().lock();
            let mut out_bytes: Vec<u8> = Vec::with_capacity(16_384);

            while RUNNING.load(Ordering::Acquire) {
                let wr = WaitForSingleObject(sample_event, 50);
                if wr != WAIT_OBJECT_0 && wr != WAIT_TIMEOUT {
                    break;
                }
                if !RUNNING.load(Ordering::Acquire) {
                    break;
                }

                loop {
                    let mut packet_frames: u32 = 0;
                    let hr_next = ((*cap_vtbl).get_next_packet_size)(
                        capture_client,
                        &mut packet_frames,
                    );
                    if hr_next < 0 || packet_frames == 0 {
                        break;
                    }

                    let mut data_ptr: *mut u8 = null_mut();
                    let mut num_frames: u32 = 0;
                    let mut flags: u32 = 0;
                    let hr_buf = ((*cap_vtbl).get_buffer)(
                        capture_client,
                        &mut data_ptr,
                        &mut num_frames,
                        &mut flags,
                        null_mut(),
                        null_mut(),
                    );
                    if hr_buf < 0 {
                        break;
                    }

                    if num_frames > 0 {
                        let sample_count = (num_frames as usize) * (CHANNELS as usize);
                        let byte_len = sample_count * 4;
                        out_bytes.clear();

                        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data_ptr.is_null() {
                            out_bytes.resize(byte_len, 0u8);
                        } else {
                            match sample_format {
                                SampleFormat::Float32 => {
                                    let slice = std::slice::from_raw_parts(data_ptr, byte_len);
                                    out_bytes.extend_from_slice(slice);
                                }
                                SampleFormat::Pcm16 => {
                                    out_bytes.reserve(byte_len);
                                    let pcm_slice = std::slice::from_raw_parts(
                                        data_ptr as *const i16,
                                        sample_count,
                                    );
                                    for &sample in pcm_slice {
                                        let f = (sample as f32) / 32768.0f32;
                                        out_bytes.extend_from_slice(&f.to_le_bytes());
                                    }
                                }
                            }
                        }

                        if stdout.write_all(&out_bytes).is_err() {
                            let _ = ((*cap_vtbl).release_buffer)(capture_client, num_frames);
                            RUNNING.store(false, Ordering::Release);
                            break;
                        }
                    }

                    let _ = ((*cap_vtbl).release_buffer)(capture_client, num_frames);
                }

                if stdout.flush().is_err() {
                    break;
                }
            }

            let _ = ((*ac_vtbl).stop)(audio_client);
            com_release(capture_client);
            CloseHandle(sample_event);
            com_release(audio_client);
            CoUninitialize();
        }
    }
}

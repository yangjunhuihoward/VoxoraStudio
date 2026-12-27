# Release architecture

The React and Fluent UI workspaces run in a Tauri 2 shell. The shell owns file selection and loopback sidecar lifecycle. Python manages file snapshots, recovery, jobs and result identities. UUID compatibility fields represent workspaces. Normal sessions do not require a legacy catalog. Legacy library support remains separate. B2 maps frames and subtitles to measured narration.

The Release identity has a separate named mutex, WebView profile, credential target and user data path. Local acquisition is limited to Whisper Small through an expiring review offer and an isolated, digest-checked Windows worker. Optional OpenAI operations need authorization. Existing Director modules remain referenced from production and recovery. The direct job boundary denies Director requests.

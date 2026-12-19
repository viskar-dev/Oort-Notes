use note_core::ai::chatgpt::oauth::{self, Attempt, Callback};
use std::sync::Arc;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Notify,
};

pub async fn wait(
    listener: TcpListener,
    attempt: &Attempt,
    cancel: Arc<Notify>,
) -> Result<(String, String, TcpStream), String> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(600);
    let expected_host = listener
        .local_addr()
        .map_err(|_| "ChatGPT callback listener address is unavailable")?
        .to_string();
    loop {
        let connection = tokio::select! {
            _ = cancel.notified() => return Err("ChatGPT sign-in cancelled".into()),
            connection = tokio::time::timeout_at(deadline, listener.accept()) => connection.map_err(|_| "ChatGPT sign-in expired; start a fresh sign-in")?.map_err(|_| "ChatGPT callback listener failed")?,
        };
        let (mut stream, _) = connection;
        let request = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let mut bytes = Vec::new();
            let mut chunk = [0u8; 2048];
            while bytes.len() < 16384 {
                let count = stream.read(&mut chunk).await.ok()?;
                if count == 0 {
                    return None;
                }
                bytes.extend_from_slice(&chunk[..count]);
                if bytes.windows(4).any(|part| part == b"\r\n\r\n") {
                    return String::from_utf8(bytes).ok();
                }
            }
            None
        })
        .await
        .ok()
        .flatten();
        let Some(request) = request else {
            continue;
        };
        let hosts: Vec<_> = request
            .lines()
            .skip(1)
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.eq_ignore_ascii_case("host"))
            .map(|(_, value)| value.trim())
            .collect();
        if hosts.len() != 1 || !hosts[0].eq_ignore_ascii_case(&expected_host) {
            respond(&mut stream, false).await;
            continue;
        }
        let mut first = request.lines().next().unwrap_or("").split_whitespace();
        if first.next() != Some("GET") {
            respond(&mut stream, false).await;
            continue;
        }
        let target = first.next().unwrap_or("");
        match oauth::parse_callback(target, attempt) {
            Ok(Callback::Authorized { code, client_id }) => return Ok((code, client_id, stream)),
            Ok(Callback::Denied) => {
                respond(&mut stream, false).await;
                return Err(
                    "ChatGPT authorization was declined. You can retry or keep using your API key."
                        .into(),
                );
            }
            Err(_) => respond(&mut stream, false).await,
        }
    }
}

pub async fn respond(stream: &mut TcpStream, success: bool) {
    let text = if success {
        "ChatGPT sign-in saved. Return to Oort Notes to review your account and plan permissions."
    } else {
        "ChatGPT sign-in did not complete. Return to Oort Notes for the error and start a fresh attempt."
    };
    let body = format!("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>Oort Notes</title></head><body><h2>{text}</h2><script>history.replaceState(null,'','/auth/callback');</script></body></html>");
    let response = format!("HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", if success { "200 OK" } else { "400 Bad Request" }, body.len());
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

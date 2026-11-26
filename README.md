# Stremio Canvas

A self-hosted Stremio Web player that draws decoded video frames onto a canvas and plays sound through Web Audio. Use your usual Stremio account, library, and configured add-ons in a browser. The client requests hardware decoding through WebCodecs. Codec support and actual acceleration depend on the viewing device.

**Install on one Windows PC and open its player URL on the device you watch on.** This is an alternative web client with its own gateway. The official desktop and mobile apps keep their built-in player. The project is independent of Stremio.

## Install on Windows

Install the Windows desktop edition of Stremio that includes the streaming engine, Git for Windows with its bundled OpenSSL, and Node.js 24 with npm. Install into a directory owned by your Windows user. [Stremio downloads](https://www.stremio.com/downloads) · [Git for Windows](https://gitforwindows.org/) · [Node.js](https://nodejs.org/en/download)

```powershell
npm install --global pnpm@11.8.0
git clone https://github.com/aravishankar/stremio-canvas.git
cd stremio-canvas
pnpm install --frozen-lockfile
pnpm run setup
pnpm start
```

Setup fetches a pinned upstream Stremio Web revision, applies the files in `web-overlay/`, builds the client, generates a ten-second test clip, and creates a unique gateway password and internal TLS key. Rerunning setup preserves the login and key. If Stremio is installed in a custom directory, set `$env:STREMIO_INSTALL` to the directory containing `stremio-runtime.exe`, `server.js`, `ffmpeg.exe`, and `ffprobe.exe` before setup and startup.

1. On the host PC, open [the local test clip](http://127.0.0.1:17421/test). At the browser login prompt use the username and password from `.local/credentials.json`. The moving pattern has a tone and an English subtitle track.
2. Open [the player](http://127.0.0.1:17421/) and sign in to your own Stremio account from the account menu. The browser login protects the gateway. Stremio sign-in syncs your library and add-ons.
3. Select a title and a direct HTTPS stream from your configured add-on. For debrid playback, configure the provider through your usual add-on setup. The gateway resolves the add-on request and retrieves the media from the same host network.
4. To watch on a second device, configure your own HTTPS hostname and open it in a WebCodecs-capable browser. [Cloudflare deployment guide](docs/cloudflare.md)

## Playback and diagnostics

The player supports forward and backward seeks, paused-frame preview, resuming, audio track selection, and text subtitles. Matroska, WebM and MP4 streams can fall back to the local engine for compatible segments or stereo AAC. Embedded text captions are extracted on demand. DRM, torrent-only results, casting and bitmap subtitles are outside the supported playback path.

For browser and network diagnostics, stop the gateway, run `pnpm run probes`, then run `pnpm start` again. Open `/probe` on the viewing device for codec, frame timing and throughput measurements. Use `/probe/speed.html` to compare single and parallel segment downloads. Both use locally generated media. A source that ignores HTTP ranges can still be slow to seek.

## Operate and update

- Keep the gateway and streaming engine running on the host PC. The launcher starts both, waits for the engine to answer and stops the other process if either exits. Press Ctrl+C to stop them. The default loopback ports are 17421 for the gateway and 17423 for the engine. Use `PORT` and `ENGINE_PORT` to change them.
- For unattended use, configure Windows Task Scheduler to launch the absolute path to `node.exe` with the absolute, quoted path to `scripts/start.mjs` as its argument. Run it as the Windows user who installed Stremio. Select a startup trigger and enable restart on failure. Set `STREMIO_INSTALL` for that user if required. Use the same port values in the gateway and your proxy configuration.
- To update, stop the launcher, run `git pull --ff-only`, `pnpm install --frozen-lockfile`, and `pnpm run setup`, then start it again. The upstream checkout in `stremio-web/` is generated. Make client changes in `web-overlay/`.
- Keep `.local/` private. It contains the gateway credential, local TLS material, and engine state. Rotate the gateway password by editing the credentials file and restarting. The minimum password length is 16 characters. Playback sessions are in memory and reset on restart. Stremio account data syncs through Stremio.
- To uninstall, stop the launcher, remove any scheduled task, remove your hostname route and tunnel connector if configured, and delete this checkout. Your installed Stremio Desktop application is separate.

## Develop and verify

`pnpm test` runs the gateway unit tests. `pnpm run build` rebuilds the pinned web client. With the gateway running, `pnpm run test:gateway` verifies login, session isolation, byte ranges and compressed bundle delivery. `pnpm run smoke` launches Edge with a temporary profile and verifies that the demo draws changing frames. Set `SMOKE_SEEK=1` for forward, backward, rapid and paused seeks, `SMOKE_COMPAT=1` to force engine conversion, or `SMOKE_CAPTIONS=1` to test subtitle selection. Tests use the demo and the credentials generated for this install.

The gateway, byte-range adapter, captions, and converter live in the root modules. `public/player.mjs` owns decoding and playback timing. The build installs Mediabunny from the pinned registry package. Stremio Desktop and its native binaries are supplied by each installer. [Upstream Stremio Web](https://github.com/Stremio/stremio-web/tree/dcb51f10c759e1173bae1e2c23b920777e91e128) · [Mediabunny source and MPL 2.0 license](https://github.com/Vanilagy/mediabunny) · [Project license](LICENSE.md)

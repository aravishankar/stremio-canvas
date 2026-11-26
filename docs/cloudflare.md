# Use your own hostname with Cloudflare

Run the Windows installation first and confirm that `http://127.0.0.1:17421/test` plays on the host. The gateway, Stremio engine and FFmpeg run on that PC. Your remote browser needs HTTPS for WebCodecs. Cloudflare Pages or a Worker alone cannot run this stack.

## Choose how media reaches the browser

A published Cloudflare Tunnel hostname carries the video bytes as well as the interface. Cloudflare applies its video-delivery terms to public tunnel hostnames on Free, Pro and Business plans. Use the tunnel route below only if your arrangement with Cloudflare permits this video workload. The DNS-only route lets your own origin carry the media. Cloudflare Stream is a separate video product and would require a different integration. [Cloudflare video-delivery policy](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)

## Named tunnel

1. Add a domain you control to Cloudflare. In the Cloudflare dashboard open **Networking → Tunnels**, create a tunnel and give it a name.
2. On the Windows machine running the gateway, install `cloudflared`. Select the Windows connector in the dashboard and run its generated service installation command in an elevated terminal. The tunnel token belongs only on the connector machine. Wait for the dashboard to report a healthy connector. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
3. Open the tunnel’s **Routes** section and add a **Published application**. Choose your own subdomain, such as `player.example.com`. Set the service type to **HTTP** and the address to **127.0.0.1:17421**. If you changed `PORT`, use that port here. The dashboard creates the DNS record. The gateway is the only service the route needs. [Published application routes](https://developers.cloudflare.com/tunnel/concepts/routing/)
4. Use your gateway’s private caching headers and ensure no custom cache rule overrides them. Open your chosen hostname over HTTPS on another network. Confirm the browser prompts for gateway credentials, then visit `/test` and seek in the clip. Sign in to Stremio after that test passes.

A **502** with a healthy connector usually warrants checking the local test URL, tunnel service address, and whether the launcher is running. A browser password prompt is expected. The engine port and its temporary media listener are loopback-only.

## Cloudflare DNS with your own HTTPS origin

This route requires a publicly reachable IP, access to inbound TCP ports 80 and 443, and sufficient host upload bandwidth. A home connection behind carrier-grade NAT generally needs a different reachable origin.

1. Add an **A** record for your player hostname pointing to your public IPv4 address. Select **DNS only** in Cloudflare. Add an AAAA record only if the origin is also reachable over IPv6. [Cloudflare DNS proxy status](https://developers.cloudflare.com/dns/proxy-status/)
2. Install Caddy on the host and save the following as a Caddyfile, replacing the example hostname with yours. If the gateway uses a different port, update the upstream. [Caddy reverse proxy quick start](https://caddyserver.com/docs/quick-starts/reverse-proxy)

   ```caddyfile
   player.example.com {
       reverse_proxy 127.0.0.1:17421
   }
   ```

3. Allow inbound TCP 80 and 443 to Caddy and, on a home router, forward those two ports to the host. Keep the gateway and engine bound to loopback. Run `caddy run --config Caddyfile` from the directory containing the file. Caddy obtains the public HTTPS certificate.
4. From another network, open your HTTPS hostname and visit `/test`. For ongoing use, run Caddy and the player launcher at startup. To remove remote access, remove the DNS record, stop the proxy and remove its port forwards.

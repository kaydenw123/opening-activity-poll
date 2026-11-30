# Opening Activity: live class poll

A single Node server with one SQLite file. Students scan a QR code, choose Group A or B, see only their group's prompt, and rate 1–7. The presenter page shows live counts and then reveals the two means side by side.

- Student page: `/j/<CODE>` (the QR code points here; `/` redirects to the poll that's currently open)
- Presenter page: `/host` (your browser asks for a password; any username works)

## Requirements
Node.js 22.13 or newer (`node -v`). No database server is needed; responses are stored in `data/poll.db`.

## Settings (environment variables)
| Variable | Required | What it does |
|---|---|---|
| `HOST_PASSWORD` | yes | Password for `/host` |
| `PUBLIC_BASE_URL` | recommended | URL that phones can reach, e.g. `https://abc.trycloudflare.com`. Used for the QR code and join URL. If you leave it out, the app uses your laptop's Wi-Fi IP when you open `/host` on localhost, or otherwise the address you opened `/host` on. |
| `PORT` | no | Defaults to 3000 |
| `DATA_DIR` | no | Folder for `poll.db`. Defaults to `./data` |

## Rehearse on your laptop
```bash
npm install
HOST_PASSWORD=pickone npm start
```
1. Open `http://localhost:3000/host`, enter the password, type the label "Rehearsal", and click **Open a new poll**.
2. Scan the QR code with your phone. It points to your laptop's Wi-Fi IP, so your phone has to be on the same network.
3. Campus Wi-Fi often blocks one device from reaching another. If your phone can't load the page, use the tunnel described below. It works on any network.

## Host it for class (simplest option: your laptop plus a free tunnel)
Install `cloudflared` (`brew install cloudflared` on a Mac). Then use two terminals:
```bash
# terminal 1
HOST_PASSWORD=pickone npm start
# terminal 2
cloudflared tunnel --url http://localhost:3000
```
The tunnel prints a public `https://….trycloudflare.com` URL. Open **that URL + `/host`** on the projector laptop. The QR code then uses the tunnel address automatically. You can also restart the server with `PUBLIC_BASE_URL=https://….trycloudflare.com` to set it explicitly. Each time you start a quick tunnel, it gets a new URL, so start it before class and test it with your phone.

### Alternative: a cloud host
Deploy this folder to any Node host (Render, Railway, Fly.io, etc.):
- Build command: `npm install`. Start command: `npm start`.
- Set `HOST_PASSWORD` and `PUBLIC_BASE_URL` (your app's URL).
- Attach a persistent disk or volume and set `DATA_DIR` to its mount path. Without one, the data survives page refreshes but can be lost when the host restarts.
- Free tiers that sleep when idle load slowly the first time, so open `/host` a few minutes before class.

## Run of show (~90 s)
1. Before class: on `/host`, click **Open a new poll** with the label "Class". This closes any rehearsal poll, and the new poll gets a new QR code and code.
2. Project the QR screen. Students scan it, pick their side, reflect, and rate. Watch the counts climb.
3. Click **Close voting & reveal results**. New submissions are rejected right away, including from phones that already have the page open.
4. To run it again, use **Open a new poll** in the bottom-right corner of the results screen.

## Privacy and integrity
- The app stores only the group (A/B), the rating (1–7), and a random per-browser ID in a cookie. That ID keeps refreshes, double taps, and resubmits from adding a second vote.
- Each student's phone receives only their own group's prompt from the server. The means are sent only to the presenter page, and only after voting is closed.
- To wipe all data, stop the server and delete the `data/` folder.

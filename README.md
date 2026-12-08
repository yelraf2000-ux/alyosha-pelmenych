# Алёша Пельменыч — online shop

Storefront, admin panel and API for a small dumpling producer in Yerevan. Buyers build a cart and leave
an order request; the owner gets a Telegram message and contacts them. There is no online payment and
no customer accounts. The full specification is in [SPEC.md](SPEC.md); what the client still has to
provide is in [TODO_CLIENT.md](TODO_CLIENT.md).

| Part | Where | What |
| --- | --- | --- |
| Storefront and admin | `apps/web` | React, Vite, TypeScript. The admin lives at `/admin`. |
| API | `apps/api` | Fastify, PostgreSQL, Drizzle. Migrations are in `apps/api/drizzle`. |
| Shared types and validation | `packages/shared` | Used by both. |
| Deployment | `Dockerfile`, `docker-compose.yml`, `deploy/` | Caddy, API, Postgres, daily backups. |

## Local development

You need Node.js 22 and PostgreSQL installed (only its programs are used; see below).

```bash
npm install
cp apps/api/.env.example apps/api/.env
npm run db:start
npm run db:migrate
npm run db:seed
npm run dev
```

- Shop: http://localhost:5173
- Admin: http://localhost:5173/admin. The development password is the `DEV_ADMIN_PASSWORD` constant
  in `apps/api/src/auth.ts`.
- API: http://localhost:3000 (the shop reaches it through Vite's proxy)

`npm run db:start` creates a private Postgres in `.devdb/` on port 54329, with no password, using the
Postgres programs already on your machine. It does not touch any other Postgres you run. If the
programs are not on `PATH` and not under `C:\Program Files\PostgreSQL`, set `PG_BIN` to their `bin`
folder. To use your own server instead, change `DATABASE_URL` in `apps/api/.env`.

Without Telegram settings, order notifications are printed in the API's terminal output.

### Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | API and shop together, restarting on changes |
| `npm test` | API tests, on the separate `alyosha_test` database |
| `npm run typecheck` | Type-check the API and the shop |
| `npm run db:start` / `db:stop` | Start or stop the local dev database |
| `npm run db:migrate` | Apply new migrations |
| `npm run db:seed` | Add the three placeholder products and the default texts (skips what exists) |
| `npm run db:generate` | After changing `apps/api/src/db/schema.ts`: write a new migration |
| `npm run admin:password` | Set the local admin password |
| `npm run build` | Production build of the shop into `apps/web/dist` |
| `npm run build:demo` | Static demo into `apps/web/dist-demo`: runs without a server, no admin |

## Settings (environment variables)

Secrets live only in `.env` files, which are git-ignored. Locally that is `apps/api/.env`; on the
server it is `.env` next to `docker-compose.yml`.

| Variable | Local | Server | Meaning |
| --- | --- | --- | --- |
| `DATABASE_URL` | set | built by Compose | Postgres connection string |
| `DATABASE_URL_TEST` | set | — | Database that `npm test` empties and uses |
| `PUBLIC_BASE_URL` | `http://localhost:5173` | built from `DOMAIN` | The site's address. The only origin allowed by CORS and by the admin. |
| `DOMAIN` | — | set | Domain without `https://` and without `www` |
| `POSTGRES_PASSWORD` | — | set | Database password |
| `ADMIN_PASSWORD_HASH` | dev value | set | Hash of the admin password (bcrypt, or base64 of it) |
| `SESSION_SECRET` | dev value | set | Signs the admin session cookie; at least 32 characters |
| `TELEGRAM_BOT_TOKEN` | optional | set | Bot that sends the notifications |
| `TELEGRAM_CHAT_ID` | optional | set | Who receives them |
| `COURIER_BOT_TOKEN` | — | optional | The delivery bot, where couriers apply. A different bot from the one above. |
| `UPLOADS_DIR` | `uploads` | set in the image | Folder for product photos |
| `TRUST_PROXY` | `0` | set by Compose | `1` only behind the reverse proxy |
| `PORT` | `3000` | set in the image | API port |

With `NODE_ENV=production` the API refuses to start if the admin password or `SESSION_SECRET` is
missing or is still the development value.

## Deploying to a server

For a fresh Ubuntu 24.04 VPS. One vCPU and 1 GB of memory are enough to run the shop; building the
images on 1 GB needs the swap file from step 1.

Before you start, point the domain's DNS **A record** at the server's IP address. The HTTPS certificate
cannot be issued until that record works.

### 1. Prepare the server

Log in as root (or use `sudo`).

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

```bash
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443 && ufw --force enable
```

```bash
curl -fsSL https://get.docker.com | sh
```

### 2. Get the code

Keep the project in a private Git repository and clone it:

```bash
git clone <your repository URL> /opt/alyosha && cd /opt/alyosha
```

### 3. Create `.env`

```bash
cp .env.production.example .env
```

Fill in `DOMAIN`, then generate the two secrets and paste them in:

```bash
openssl rand -hex 24
```

```bash
openssl rand -hex 32
```

The first is `POSTGRES_PASSWORD`, the second is `SESSION_SECRET`.

### 4. Build, then set the admin password

```bash
docker compose build
```

```bash
docker compose run --rm --no-deps api node apps/api/dist/set-admin-password.js --print
```

It asks for the password twice without showing it, and prints an `ADMIN_PASSWORD_HASH=…` line.
Put that line into `.env`.

### 5. Start

```bash
docker compose up -d
```

The first start takes a minute: the database is created, migrations run, and Caddy gets the
certificate. Check that all four services are up:

```bash
docker compose ps
```

On the very first deploy, add the placeholder products and default texts:

```bash
docker compose exec api node apps/api/dist/seed.js
```

Open `https://<your domain>` and `https://<your domain>/admin`. The owner then replaces the
placeholders himself in the admin (see [TODO_CLIENT.md](TODO_CLIENT.md)).

Use the domain exactly as written in `DOMAIN`. There is no `www` address; if you want one, add a
second site block to `deploy/Caddyfile` that redirects it.

### Updating

```bash
cd /opt/alyosha && git pull && docker compose up -d --build && docker image prune -f
```

New database migrations are applied automatically when the API container starts.

### Logs

```bash
docker compose logs -f api
```

Replace `api` with `web` (HTTPS and certificates), `db` or `backup`.

## Running on Render

The shop runs on [Render](https://render.com) from [render.yaml](render.yaml): one web service
(the API also serves the storefront), a 1 GB disk for product photos and videos, and a Postgres,
all on Render's smallest paid plans. Together they cost about $13.25 a month, billed by the second
to the card on the account's Billing page.

Every push to the repository's main branch is built and deployed. Render also re-reads
`render.yaml` on each push, so **a change of plan or disk size in that file changes the bill**.
Sizes can be raised later but not lowered.

- Migrations run on every start, and an empty database gets the placeholder products and texts.
- Secrets (`ADMIN_PASSWORD_HASH`, `TELEGRAM_BOT_TOKEN`, the `TELEGRAM_CHAT_ID*` variables) are set
  on the service's **Environment** page, never in the repository.
- With a disk attached, Render stops the old version before it starts the new one: the site is
  away for a few seconds on each deploy.
- The paid database keeps Render's own backups (point-in-time recovery for the last 3 days). The
  disk with photos is not copied anywhere else by this project.
- The account includes 5 GB of traffic a month; more is billed per GB.
- The shop's address is https://pelmeni.am. The domain is registered at name.am, where two DNS
  records point it at Render (`A` for `pelmeni.am` → `216.24.57.1`, `CNAME` for `www` →
  `alyosha-pelmenych.onrender.com`); Render issues and renews the certificate. `PUBLIC_BASE_URL`
  in `render.yaml` names that address: the admin accepts logins only from it, so the admin is at
  https://pelmeni.am/admin and not at the `onrender.com` address, which still shows the shop.

### Starting from nothing

1. Push this repository to GitHub.
2. Create the admin password hash on your own machine and copy the printed value (the part after `=`):

   ```bash
   npm run admin:password -w @alyosha/api -- --print
   ```

3. Add a card on Render's **Billing** page.
4. On https://dashboard.render.com choose **New → Blueprint**, connect the GitHub repository, and
   paste the hash into `ADMIN_PASSWORD_HASH` when asked. The two Telegram fields may stay empty.
5. Press **Apply**. The first build takes several minutes. The shop then opens at the
   `https://<name>.onrender.com` address Render shows; the admin is at `/admin`.

### Trying it for free

Set both plans in `render.yaml` to `free` and remove `disk` and `diskSizeGB`; no card is needed.
The free plan is for a demo only:

- the service sleeps after 15 minutes without visitors, and the next visitor waits about a minute;
- there is no disk, so photos and videos uploaded in the admin disappear when the service restarts
  or sleeps (the shop then shows the drawn placeholder again);
- the free database stops working 30 days after it is created and is deleted two weeks later;
- there are no backups.

## Product photos and videos

Both are uploaded on a product's page (or a news post's, see «Новости» below) in the admin and
stored in the uploads folder (`apps/api/uploads` locally, the `uploads` volume on the server).

- **Photos** (JPG, PNG or WebP, up to 12 MB) are resized to 400 px and 1000 px WebP.
- **Videos** (any clip a phone records, up to 100 MB) are converted to a small MP4: at most 720 px
  on the short side, cut to one minute, **without sound**. A poster picture is made from the clip.
  Converting happens while the owner waits, about a minute for a typical clip on a one-core
  server, and one video is converted at a time. On the product page the video is only downloaded
  when a buyer presses play.

The converter (ffmpeg) needs nothing extra: in development it is installed with the project's
dependencies, and the Docker image takes it from the system packages (`FFMPEG_BIN` points at it). Until a product has a real photo it shows the picture built by
`node scripts/product-art/build.mjs`; put replacement pictures into `scripts/product-art/incoming`
under the product's slug and run that script again.

Videos need a disk, so they do not survive on Render's free plan.

## Backups

The `backup` service writes into `backups/` on the server every night at 23:00 UTC (03:00 in Yerevan):

- `db-<date>.dump`: the whole database
- `uploads-<date>.tar.gz`: the product photos

Files older than 14 days are deleted. To make a backup right now:

```bash
docker compose exec backup sh /usr/local/bin/backup.sh
```

These files are on the same server as the shop. Copy them somewhere else regularly, for example
from your own computer:

```bash
scp -r root@<server>:/opt/alyosha/backups ./alyosha-backups
```

### Restoring

The database (replaces everything in it with the backup):

```bash
docker compose stop api
docker compose exec -T db pg_restore -U alyosha -d alyosha --clean --if-exists --no-owner < backups/db-<date>.dump
docker compose start api
```

The photos:

```bash
docker compose run --rm --no-deps --user root -v "$PWD/backups:/backups:ro" api sh -c "tar -xzf /backups/uploads-<date>.tar.gz -C /data && chown -R node:node /data/uploads"
```

## Telegram bot

One bot does two jobs:

- **For the owner (the admin chats):** a message for every new order and every «Свой рецепт»
  request. Both come with buttons under them —
  «Подтвердить», «Выполнен», «Отменить», «Вернуть в новые» — which do exactly what the same
  buttons in the admin panel do (stock included) and rewrite the message to show the new status.
  `/orders` lists everything still open, and `/password` sends a link for setting a new admin
  password (see "Admin password").
- **For buyers:** after ordering, the thank-you page offers «Получать уведомления в Telegram».
  The buyer who follows it and presses **Start** gets the order back as a message, then a message
  at every change of its status, each with a «Написать Алёше» button that opens a chat with the
  owner. Telegram lets a bot write only to people who pressed Start in it; a @username typed into
  a form is not enough, which is why there is a button to follow.

Setting it up:

1. In Telegram, open **@BotFather**, send `/newbot`, choose a name and a username. BotFather replies
   with the bot **token**. Keep it secret: whoever has it controls the bot.
2. Put the token into the server's settings as `TELEGRAM_BOT_TOKEN` (`.env` on a server, the
   service's Environment page on Render) and restart. On start the server tells Telegram where to
   deliver messages (`<PUBLIC_BASE_URL>/api/telegram/webhook`); the log says
   `Telegram bot @… is connected`. This needs a public **https** address, so it does not work on
   `localhost`.
3. The owner opens the bot, presses **Start** and sends `/chatid`. The bot answers with a number.
4. Put that number into `TELEGRAM_CHAT_ID` and restart. From now on new orders arrive in his chat,
   and that chat is an **admin chat**: the buttons under the orders work there and nowhere else.
   Several admins: several numbers separated by commas (`111, 222`), a variable of its own per
   admin (`TELEGRAM_CHAT_ID2`, … — any name that starts with `TELEGRAM_CHAT_ID`), or one group (below).
5. In the admin, «Настройки → Ваш личный Telegram»: the owner's own username. That is where the
   «Написать Алёше» button leads.

To send the owner's notifications to a group instead (so that two people see the orders), add the
bot to the group, send `/chatid` there and use the number it answers with (a negative one) as
`TELEGRAM_CHAT_ID`. Apart from that command the bot speaks in private chats only.

The bot can be created under the developer's Telegram account and handed over later: in
@BotFather, `/mybots` → the bot → «Transfer Ownership». The token stays the same, so nothing on
the server changes.

What buyers are told is in `apps/api/src/services/buyer-bot.ts`; the admin side is in
`apps/api/src/services/admin-bot.ts` and `apps/api/src/notify.ts`.

## Couriers

Couriers have a Telegram bot of their own, separate from the shop's, so that they and the buyers
never meet in one chat. This section is about applying and being approved; "Deliveries" below is
about bringing an order, and "Levels, favourites, the clock and the map" about the rest.

**Applying.** Anyone may start the delivery bot. It asks six things, one message at a time:
first name, surname, district (buttons for Yerevan's twelve, or typed), transport (on foot,
bicycle, kick scooter, motorcycle or scooter, car: buttons only), a selfie, and the phone
number, which is taken with Telegram's «share contact» button, so it is the account's own number
and not a typed one. `/restart` begins again. Nobody is shown to the owner before the last answer.

**Approving.** The application appears in the admin under «Курьеры», and the shop's own bot tells
the admin chats about it. The owner approves or refuses; the delivery bot tells the courier. Later
he can block and unblock, mark «Документ видел» after looking at an ID in person (nothing of the
ID is stored), set the level («Новичок» / «Проверенный»), correct the transport, star a favourite, and keep a private
note. Only a change of status is told to the courier.

**What is stored.** The Telegram account's number, the name, district, transport, phone and one selfie, made
small (640 px). The selfie is kept in the database, not in the uploads folder, which is public: it
is served only to the signed-in owner. «Удалить» removes the courier and the selfie for good; the
same account may apply again from nothing.

Setting it up:

1. In **@BotFather**, `/newbot`: a second bot, for example «Алёша Доставка». Keep its token secret.
2. Put the token into `COURIER_BOT_TOKEN` (the service's Environment page on Render, `.env` on a
   server) and restart. The log says `Delivery bot @… is connected`. Like the shop's bot it needs
   the public https address, so it does not work on `localhost`.
3. Give future couriers the link `https://t.me/<the bot's username>`.

The server refuses to start if both bots are given the same token: the second would take over
the first one's messages.

The bot's wording and the questions are in `apps/api/src/services/couriers.ts`.

## Deliveries

An order with courier delivery gets a «Курьер» block on its page in the admin.

1. **The owner sends it out.** He names the courier's fee, a rough «куда» (a district), and whom
   to offer it to: every approved courier, or one. He does this once the order is paid: a courier
   takes no money from the buyer.
2. **Couriers are told** in the delivery bot: the order's number, the district, the fee and the
   goods. Not the address and nothing about the buyer. Under the message is «Взять заказ».
3. **The first to press has it**, in the chat or in the cabinet; everyone after him is told it is
   taken. Only now does he see the address, the buyer's name and phone, and the comment.
4. **Before the pickup he may give it back** («Отказаться»): the order is offered again, to
   everyone. After the pickup he cannot.
5. **«Забрал заказ».** The buyer gets a four-digit code in the shop's bot, if he follows his
   order there; if he does not, the owner is asked to pass it on (the code is on the order's page).
6. **At the door the buyer says the code**, the courier types it and presses «Доставил». The
   order becomes «Выполнен», which tells the buyer as usual. After five wrong codes the cabinet
   stops taking them and the owner is told.

The owner can at any point «Отменить доставку» (the courier is told; the order may be sent out
again) or «Закрыть без кода» (the buyer lost the code, the courier's phone died). Cancelling the
order calls its courier off; marking it «Выполнен» by hand closes a delivery a courier has taken.

**Money.** The fee is what the owner pays the courier, after delivery. «Курьеры» shows per courier
how many orders he has brought and «К выплате»; «Выплачено» marks all of it paid and the bot tells
him the sum. The courier's cabinet shows the same numbers from his side. A courier who has brought
an order cannot be deleted, only blocked: his deliveries are the shop's history.

### Levels, favourites, the clock and the map

**Levels.** A new courier is a «Новичок»: he takes one order at a time, and only orders whose
goods cost no more than 20 000 ֏ (he is not even told about larger ones). With his fifth delivered
order he becomes «Проверенный» by himself and is told so; the limits are gone. The owner can set
either level by hand at any time, and an order he offers a novice by name passes both limits: that
is his own decision.

**Favourites.** An order offered to everyone goes to the starred couriers first. For three minutes
only they are told and only they can take it; then everyone else is told. With no favourites, and
for an order given back by a courier, there is no waiting.

**By the clock.** Every half a minute the server looks for:

- an order nobody has taken for 10 minutes — the owner is told once;
- a courier who took an order 40 minutes ago and has not picked it up — he is reminded, the owner
  is told, and it is counted as «опоздал к выдаче». The order stays his: the owner decides whether
  to call him or to cancel the delivery and send it out again (the food may be what is late).

**The map.** A courier shows where he is by sharing a live location in the delivery bot's chat
(📎 → «Геопозиция» → «Транслировать геопозицию»): Telegram keeps sending it with the phone locked.
While he carries an order, the shop's bot shows him as a moving pin to the buyer (if the buyer
follows the order in the bot) and to the admin chats, from «Забрал заказ» to the door, and the
order's page links to his last point on the map. Every point is also kept as the delivery's trail
(table `delivery_points`), at most one in ten seconds; nothing shows the trail yet, it is there to
be looked up if an order goes missing.

«Настройки → Курьеры → Требовать геопозицию при доставке» (off by default) makes it a rule: no
«Забрал заказ» without a live location, and if it goes off on the way (he stops it, or the time he
chose runs out) he is asked to turn it on and the owner is told once. The buyer's code still closes
the delivery either way. Without the switch, sharing is the courier's choice.

**What the shop counts** on a courier's card, by itself: orders delivered and the average time
from pickup to door, orders he took and gave back, times he was late to the pickup, deliveries
during which his required location went off, when he last opened the cabinet, and where he was
last seen. There are no stars from buyers.

The five numbers above (20 000 ֏, 5 deliveries, 3, 10 and 40 minutes) are constants in
`packages/shared/src/couriers.ts`.

### The two mini apps

Both are pages of this site opened inside Telegram, and neither has a password: Telegram signs who
opened the page with the bot's token, and the server checks that signature on every request.

- **The courier's cabinet** (`/courier`): the «Кабинет» button next to the input field in the
  delivery bot, and «Открыть кабинет» under its messages. Free orders, the orders he has taken,
  earnings and history. It opens for approved couriers only; a blocked one is out at his next tap.
- **The admin** (`/admin`): the «Админка» button next to the input field in the shop's bot, in the
  owner's own chats (the private ones among `TELEGRAM_CHAT_ID`; a group has no such button). It
  opens already signed in. This rests on the same trust as the order buttons and `/password`:
  whoever holds an admin chat's Telegram account runs the shop.

The pages read Telegram's data from the address instead of loading Telegram's script, so the
site's «own scripts only» policy is unchanged. They work in Telegram's phone and desktop apps.
Telegram's web version shows mini apps in a frame, which the site forbids; they do not open there.

In development there is no Telegram: without `COURIER_BOT_TOKEN` the server stands in for the
delivery bot (its messages go to the API log) and `/courier?dev=<telegram id>` opens that
courier's cabinet. Neither exists in production.

The rules are in `apps/api/src/services/deliveries.ts`, who is told what in
`apps/api/src/services/delivery-flow.ts`, the cabinet in `apps/web/src/courier/CourierApp.tsx`.

### Delivery priced by distance

In the admin, «Курьеры» → «Цены доставки»: the shop's point on the map and the bands, «до 3 км —
800 ֏, до 6 км — 1 200 ֏». At checkout the buyer puts a pin on the map; the server measures the
road from the shop to it and the band it falls in is the delivery price. The buyer pays it with
the order (nothing above the free-delivery threshold, when the shop pays), and the courier is
paid the band's price in full: the order's page shows it and nobody types a fee. Past the last
band the shop does not deliver. With no bands, or when the buyer's map did not load, delivery is
priced the old way, from the settings.

The road is measured in the server itself, with no outside service: `apps/api/data/yerevan-roads.bin`
is the city's streets from OpenStreetMap (© OpenStreetMap contributors, ODbL), read by
`apps/api/src/services/roads.ts`. To refresh it (new streets): `node scripts/roads/build.mjs`,
then commit the file. `ROADS_FILE` points the server at it; without the file the bands price nothing.

## Admin password

The password is never stored, only its hash, so a forgotten one cannot be looked up: a new one
replaces it. Changing it, either way below, signs out every device.

### By the owner, through the bot

For this the Telegram bot must be connected (above).

1. In an admin chat he sends the bot `/password`.
2. The bot answers with a link, written out in the message. It works for 15 minutes and once;
   asking again cancels the previous link.
3. The page asks for the new password twice (at least 10 characters) and saves it.
4. Every admin chat is told «Пароль от админки изменён».

Being in an admin chat is the whole proof of identity here, the same one that already confirms
and cancels orders, so an admin chat should hold only people who may run the shop. In a group,
everybody in it sees the link.

The password set this way is kept in the database (table `admin_password`, as a hash) and is used
instead of `ADMIN_PASSWORD_HASH` for as long as that variable keeps its value.

### On the server

This always works, also without Telegram, and it overrides a password set through the bot:
a new value in `ADMIN_PASSWORD_HASH` is the password from the next start on.

On your own machine, in the project folder:

```bash
npm run admin:password -w @alyosha/api -- --print
```

Type the new password; copy what is printed after `ADMIN_PASSWORD_HASH=`.

- **Render:** the service's **Environment** page → `ADMIN_PASSWORD_HASH` → paste → save. Render
  restarts the service.
- **Docker Compose:** replace the `ADMIN_PASSWORD_HASH` line in `.env`, then `docker compose up -d`.
  (On the server itself the same line comes from
  `docker compose run --rm --no-deps api node apps/api/dist/set-admin-password.js --print`.)

Locally, `npm run admin:password` writes the new hash straight into `apps/api/.env`.

To sign everyone out without changing the password, put a new `SESSION_SECRET` into the settings.

## «Новости»

The owner writes news in the admin («Новости»): a title, the text, a date (today unless he picks
another), a photo and a video, each optional, and «Показывать на сайте» for drafts. On the site
`/news` lists the published posts, newest first by their date: the photo (or the video's poster),
the date, the title and the beginning of the first paragraph. A post opens on a page of its own,
`/news/<id>`, with all of the text, the photo and the video. The home page has one line leading to
`/news` («Новости», a hook under it, →) between «Новинки» and «Каталог», and the footer links to
`/news` too; with no published posts the line is not there.

News photos are kept under `uploads/news`, the videos with the products' ones. Unlike a product's
clip, a news video keeps its sound (the owner may be the one speaking) and plays with it.

## Pre-orders

With «Настройки → Предзаказ» on (the default), a product that has run out can still be ordered.
What is in stock is taken from it; the rest of the line is made to order (`order_items.preorder_qty`)
and stock never goes below zero. The shop shows «Под заказ» and «Предзаказать» with the owner's
note («Будет готово через 2–3 дня»); the order, the owner's Telegram message and the buyer's
messages mark what is made to order. Cancelling or deleting an order puts back only what came out
of the stock; reopening a cancelled one takes it again and makes the rest to order. Switched off,
a sold-out product shows «Ожидается поставка» and cannot be bought. (The old «Сообщить о
поступлении» requests and the «Заявки» page were removed once pre-orders came in.)

## Editing an order

On an order's page, «Изменить заказ»: the buyer's details, the delivery and, while the order is new
or confirmed, the goods. Stock moves by the difference (the order's own goods count as available to
it), lines that were there keep the price they were bought at, and the promo code's discount and the
delivery are worked out again. A completed or cancelled order keeps its goods. Neither the buyer nor
the owner's Telegram message hears about the change.

## Labels on products and the bot's messages

- A product can carry up to three of the owner's own labels («Бест-селлер», «Острое»…), set in its
  form under «Свои плашки» and shown next to «Новинка».
- «Настройки → Сообщения бота покупателям» holds the eight messages the bot sends buyers about an
  order or a «Свой рецепт» request. The first line is bold when there are several, `{номер}` and
  `{рецепт}` are filled in, and an emptied field brings back the shop's own wording.
- «Свой рецепт» requests take a price in «Рецепты»; the bot adds it to the confirmation, and the
  statistics count priced requests that were not cancelled.

## Promo codes

The owner makes them in the admin under «Промокоды»: the code (letters of any alphabet, digits,
`-` and `_`; `pelmeni20` and `PELMENI20` are the same code), a percentage or a fixed amount off,
and what it works on — every product, or chosen categories and products (a category includes
products added to it later). Optional limits: how many orders may use it, and the last day it works
(in Yerevan time, that day included). A code can be switched off without deleting it.

- The buyer types the code at checkout and sees the discount before sending the order. The order
  checks the code again when it is placed; if it has run out or expired meanwhile, the order is not
  sent and the buyer sees why.
- The discount applies to the goods it covers only, a percentage is rounded down, and a fixed
  amount is never more than those goods cost. Delivery is never discounted, and free delivery
  still goes by the goods before the discount.
- Uses are counted from the orders: a cancelled or deleted order gives its use back. Two buyers
  racing for a code's last use are served one after the other.
- The order's page, the owner's Telegram message and the buyer's messages show the code and the
  discount. Deleting a code leaves the orders placed with it as they were.
- «Заказы → Статистика» has a «Промокоды» table for the chosen days: per code, its orders, the
  discount they got and what they came to. The period's sums are what buyers paid, after discounts.

## Deleting orders

One at a time, in the admin: an order's page ends with «Удалить заказ», and every «Свой рецепт»
request has «Удалить». Both are for test orders and mistakes: the order disappears for good, from
the statistics too, and the buyer is told nothing. A new or confirmed order gives its goods back
to the stock when it is deleted; a completed or cancelled one leaves the stock as it is. A real
order that fell through should be cancelled instead, so that it stays in the history.

All at once, before the shop opens: one command removes everything
buyers have sent: orders and «Свой рецепт» requests, with the names, phones and addresses in
them. The next order is `A-0001` again. Products, photos, texts,
settings and the admin password stay; stock is not put back, so check it under «Товары» afterwards.

On Render, in the service's **Shell** tab:

```bash
node apps/api/dist/clear-orders.js
```

That only counts what is there. The same command with `--yes` deletes it, and that cannot be undone:

```bash
node apps/api/dist/clear-orders.js --yes
```

With Docker Compose the same two commands go after `docker compose exec api`; in development it is
`npm run orders:clear -w @alyosha/api` (add `-- --yes` to delete).

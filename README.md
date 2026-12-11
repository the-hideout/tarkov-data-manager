# Tarkov Data Manager 🛢️💻

[![deploy](https://github.com/the-hideout/tarkov-data-manager/actions/workflows/deploy.yml/badge.svg)](https://github.com/the-hideout/tarkov-data-manager/actions/workflows/deploy.yml)
[![Discord](https://img.shields.io/discord/956236955815907388?color=7388DA&label=Discord)](https://discord.gg/XPAsKGHSzH)

The Tarkov Data Manager, which is forked from kokarn's original creation, is a tool to manage the Tarkov item data.

It is a web application that allows you to do the following:

- Start, stop, and interact with scanners
- View the data collected by the scanners
- Make modifications to items or add missing images

## Components 🛠️

This repo contains two main components:

- The **Tarkov Data Manager** - Web application for managing Tarkov game data and scanners.
- The **MySQL + Backup stack** - Database and optional backup jobs used by the manager.

### Tarkov Data Manager

The Tarkov Data Manager can be run locally without Docker by running the following commands:

> This section is still under construction. We are working on creating a local environment to test the application locally with Docker and a mock instance of the database. Right now, developers connect to a testing branch of the prod database. Developers also need database credentials stored in `src/tarkov-data-manager/creds.env`.
> For active developers with database connections, you can run the following commands:

1. Enter the proper directory:

    ```bash
    cd src/tarkov-data-manager
    ```

1. Install dependencies:

    ```bash
    npm install
    ```

1. Run the application:

    ```bash
    npm run dev
    ```

### Example 📸

![local example](docs/assets/data-manager-example.png)

## Running locally with Docker 🐳

> This is the suggested option for local development

First, edit the `src/tarkov-data-manager/creds.env` file to include your proper credentials.

> An example of this file can be found at [`src/tarkov-data-manager/creds.env.example`](src/tarkov-data-manager/creds.env.example).

You now have two options to start the local docker-compose stack (both do the exact same thing):

- `make run`
- `docker-compose up --build`

Browse to the web app at `http://localhost:4000`.

Production TLS and public routing for `manager.tarkov.dev` are handled by the standalone `the-hideout/ingress` repo, not by this repository.

You can test that the database has initialized correctly with the sample data by exec'ing onto the database container and running the following command:

```bash
mysql -u root -p'password' -e "USE tarkov; SELECT COUNT(*) FROM price_data;"
```

### creds.env variables

The following variables should be configured in your creds.env file for the data manager to function properly:

- `AWS_SECRET_ACCESS_KEY`/`AWS_ACCESS_KEY_ID`: For the asset and player buckets when `CDN_STORAGE_BACKEND` is `s3` (the default).
- `AUTH_PASSWORD`: The password to log into the web interface.
- `AUTH_SECRET`: Used for secure cookies.
- `CLOUDFLARE_TOKEN`: Used for putting data in cloudflare for the API.
- `PSCALE_USER`/`PSCALE_PASS`: Username and password for the database.
- `TC_USERNAME`/`TC_PASSWORD`/`TC_URL`: Connect to tarkov-changes to get latest item information.
- `TB_KEY`/`TB_URL`: Connect to tarkov-bot to get latest translation information.
- `WS_PASSWORD`: Used to authenticate commands sent to price scanners.
- `WEBHOOK_URL`: The Discord webhook url for alerts.
- `WEBHOOK_USER`: The optional user name that should be used for any sent Discord webhook alerts.

### R2 for the asset and player buckets

To switch the CDN uploader, set these values in the deployment's `creds.env`:

- `CDN_STORAGE_BACKEND=r2`
- `CDN_R2_ACCOUNT_ID`: The Cloudflare account that owns the buckets.
- `CDN_R2_ASSETS_BUCKET` and `CDN_R2_PLAYERS_BUCKET`: The R2 bucket names.
- `CDN_R2_ACCESS_KEY_ID` and `CDN_R2_SECRET_ACCESS_KEY`: R2 credentials with Object Read & Write access to those two buckets only.

Keep `S3_BUCKET` set to the public assets hostname. Asset links and cache purges still use that hostname, and player index URLs still use `players.tarkov.dev`. The existing R2 credentials for the JSON API are separate.

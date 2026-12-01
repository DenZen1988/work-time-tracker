# Work Hours & Overtime Tracker

## Table Of Content

* [Features](#features)
* [Quick Start](#quick-start)
  * [Building the image locally](#building-the-image-locally)
  * []()

A lightweight, self-hosted work hours, overtime, and absence tracker built with Flask, SQLite, Tailwind CSS, and Chart.js.

## Features

* **Live Timer & Manual Logging:** Track shifts with lunch/other break timers, or log shifts, comp time, vacation ranges, sick days, and half-days manually.
* **Overtime & Vacation Balance:** Automatic overtime calculation, annual vacation allowance, and carryover tracking with configurable expiration dates.
* **Public Holiday Sync:** Built-in holiday sync for Germany (all 16 Bundesländer) and the United States (Federal + states).
* **Interactive Charts & Summaries:** Daily, weekly, monthly, and yearly overtime & absence trends plus a monthly breakdown modal.
* **Safety & Backups:** Daily break/limit nudges, optional weekday auto-logging, rolling local SQLite snapshots, and one-click `.db` backup/restore.

## Quick Start

### Building the image locally

1. Clone the repository:

    ```bash
    git clone https://github.com/DenZen1988/work-time-tracker
    cd work-time-tracker
    ```

2. Copy `.env.example` to `.env` and set your secret key and timezone:

    ```bash
    cp .env.example .env
    ```

3. Start the Container:

    ```bash
    docker compose up -d --build
    ```

4. Open <http://localhost:5000> and login with `admin`/`admin`. You will be promoted to set your own credentials on the first login.

### Pre-built image (recommended)

1. Clone the repository:

    ```bash
    git clone https://github.com/DenZen1988/work-time-tracker
    cd cd work-time-tracker
    ```

2. Copy `.env.example` to `.env` and set your secret key and timezone:

    ```bash
    cp .env.example .env
    ```

3. Start the Container:

    ```bash
    docker compose up -d
    ```

4. Open <http://localhost:5000> and login with `admin`/`admin`. You will be promoted to set your own credentials on the first login.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| FLASK_SECRET_KEY | replace-with-a-long-random-string | Secret key used to sign login session cookies |
| DEFAULT_USERNAME | admin | Initial admin username on first boot |
| DEFAULT_PASSWORD | admin | Initial admin password (forced change on first login) |
| DAILY_TARGET_HOURS | 8.0 | Initial daily target hours before customized in UI |
| TZ | Europe/Berlin | Container timezone for live timer and auto-logging |

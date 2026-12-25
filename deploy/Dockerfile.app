# The app: Python, the pinned dependencies and server/ (ARCHITECTURE.md §18.1).
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14

# The app runs from the source tree: it finds layouts/, filters/ and web/ next to server/.
ARG RELEASE=0.1.0
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/opt/dokwizard/server \
    DOKWIZARD_CONFIG=/etc/dokwizard/dokwizard.toml \
    DOKWIZARD_SERVER_RELEASE=${RELEASE}

RUN groupadd --system --gid 10001 dokwizard-app \
 && useradd --system --uid 10001 --gid 10001 --home-dir /var/lib/dokwizard --shell /usr/sbin/nologin dokwizard-app

# git for syncing projects with git repositories (§12.7).
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/dokwizard
COPY requirements.lock ./
RUN pip install --no-cache-dir --require-hashes -r requirements.lock

COPY LICENSE ./
COPY server ./server
COPY worker ./worker
COPY layouts ./layouts
COPY filters ./filters
COPY csl ./csl
COPY web ./web
# Harper, for setups where the app serves the static files itself (§6.8).
COPY deploy/fetch_tools.py ./deploy/fetch_tools.py
RUN python3 -I deploy/fetch_tools.py --harper web/vendor/harper
# pandoc and Typst as WebAssembly for the PDF preview made in the browser (§6.4); the app offers it
# only when these files are here. --build-arg BROWSER_RENDER=0 leaves them out.
ARG BROWSER_RENDER=1
RUN if [ "$BROWSER_RENDER" = "1" ]; then python3 -I deploy/fetch_tools.py --browser-render web/vendor/browser-render; fi
# LaTeX in the browser: the proxy serves the files, the app only has to know their version.
ARG BROWSER_TEX=1
RUN if [ "$BROWSER_TEX" = "1" ]; then python3 -I deploy/fetch_tools.py --browser-tex-version web/vendor/browser-tex; fi
RUN install -d -o 10001 -g 10001 /var/lib/dokwizard /var/lib/dokwizard-publish /var/lib/dokwizard-jobs \
      /var/lib/dokwizard-jobs/run \
      /var/lib/dokwizard-cache /run/dokwizard \
 && install -d -o 0 -g 0 -m 0755 /var/lib/dokwizard-jobs/sock /etc/dokwizard
# The paths before 0.4.0, for compose and config files that still have them.
RUN for p in /var/lib/dokwizard /var/lib/dokwizard-publish /var/lib/dokwizard-jobs /var/lib/dokwizard-cache \
      /run/dokwizard /etc/dokwizard; do ln -s "$p" "$(echo "$p" | sed s/dokwizard/docwizard/)"; done

USER 10001:10001
CMD ["python", "-m", "dokwizard", "serve"]

# The app: Python, the pinned dependencies and server/ (ARCHITECTURE.md §18.1).
FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14

# The app runs from the source tree: it finds layouts/, filters/ and web/ next to server/.
ARG RELEASE=0.1.0
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/opt/docwizard/server \
    DOCWIZARD_CONFIG=/etc/docwizard/docwizard.toml \
    DOCWIZARD_SERVER_RELEASE=${RELEASE}

RUN groupadd --system --gid 10001 docwizard-app \
 && useradd --system --uid 10001 --gid 10001 --home-dir /var/lib/docwizard --shell /usr/sbin/nologin docwizard-app

# git for syncing projects with git repositories (§12.7).
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/docwizard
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
RUN install -d -o 10001 -g 10001 /var/lib/docwizard /var/lib/docwizard-publish /var/lib/docwizard-jobs \
      /var/lib/docwizard-jobs/run \
      /var/lib/docwizard-cache /run/docwizard \
 && install -d -o 0 -g 0 -m 0755 /var/lib/docwizard-jobs/sock

USER 10001:10001
CMD ["python", "-m", "docwizard", "serve"]

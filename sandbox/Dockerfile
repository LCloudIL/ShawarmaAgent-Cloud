FROM python:3.12-slim-trixie
# Same toolchain approach as runner/Dockerfile (python + node + utilities),
# plus the tools package installation needs (git, curl, ca-certificates,
# build-essential for sdists/native modules). Build-time only; user
# packages land in the persistent /home/agent volume at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash nodejs npm jq ripgrep file zip unzip bc \
      git curl ca-certificates build-essential procps \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m pip install --no-cache-dir --only-binary=:all: \
      numpy==2.2.6 \
      pandas==2.2.3 \
      matplotlib==3.10.1 \
      pillow==11.2.1 \
      scipy==1.15.2 \
      openpyxl==3.1.5 \
      pypdf==5.4.0 \
      tabulate==0.9.0 \
    && mkdir -p /ipc-runtime /home/agent \
    && chmod 700 /ipc-runtime
COPY serve.py /service.py
# The supervisor itself is root inside runsc (like the runner) so it can
# own the IPC/home volumes and drop every task to uid 10002 / gid 10001.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    SANDBOX_IPC=/ipc-runtime SANDBOX_HOME=/home/agent
CMD ["python3", "-IB", "/service.py"]

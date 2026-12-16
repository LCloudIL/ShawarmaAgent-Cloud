FROM python:3.12-slim-trixie
# Build-time only; no user-selected packages or build scripts at job time.
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash nodejs jq ripgrep file zip unzip bc \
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
    && mkdir /ipc /work && chmod 700 /ipc
COPY serve.py /service.py
CMD ["python3", "-IB", "/service.py"]

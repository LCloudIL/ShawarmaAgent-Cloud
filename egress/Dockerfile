FROM python:3.12-slim-trixie
# Stdlib-only forward proxy. Non-root; gid 10001 is shared with api/worker
# so the egress_policy volume (policy.json written by api, egress.jsonl
# written here) is group-writable from both sides. The /policy directory
# in the image seeds a fresh named volume with these owners/mode.
RUN groupadd --gid 10001 lavash \
    && useradd --uid 10003 --gid 10001 --no-create-home --shell /usr/sbin/nologin egress \
    && mkdir /policy \
    && chown 10003:10001 /policy \
    && chmod 2770 /policy
COPY serve.py /service.py
USER 10003:10001
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    EGRESS_PORT=8080 EGRESS_POLICY=/policy/policy.json EGRESS_LOG=/policy/egress.jsonl
EXPOSE 8080
CMD ["python3", "-IB", "/service.py"]

# syntax=docker/dockerfile:1
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 \
    poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus tesseract-ocr-ukr fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* && useradd --create-home --uid 10001 lavash
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY <<'PY' /usr/local/bin/start-lavash.py
import os
import sys

for name, minimum in [('APP_PASSWORD', 16), ('SECRET_KEY', 32)]:
    if len(os.environ.get(name, '').strip()) < minimum:
        sys.exit(f'{name}: minimum length is {minimum}')
provider=os.environ.get('AI_PROVIDER','ui').strip().lower() or 'ui'
if provider not in ('ui','openai','anthropic','gemini','muse','chatgpt','copilot'):
    sys.exit('Unsupported AI_PROVIDER')
if provider=='muse':
    if not os.getenv('MUSE_API_KEY','').strip() or os.getenv('AI_BASE_URL','').strip() or os.getenv('AI_MODEL') not in ('muse-spark-1.3','muse-wonder-1.0','muse-ember-1.1'):
        sys.exit('Set MUSE_API_KEY, a supported Muse AI_MODEL and an empty AI_BASE_URL.')
if provider in ('openai','anthropic','gemini') and not os.getenv('AI_API_KEY'):
    sys.exit('AI_API_KEY required for API provider (or use AI_PROVIDER=ui to configure keys in Web UI)')
if provider in ('chatgpt','copilot') and os.getenv('ENABLE_'+provider.upper())!='1':
    sys.exit('Enable matching subscription compose configuration')
os.execvp(sys.argv[1], sys.argv[1:])
PY
USER lavash
ENTRYPOINT ["python", "/usr/local/bin/start-lavash.py"]
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

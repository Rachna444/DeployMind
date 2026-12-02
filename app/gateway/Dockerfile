FROM python:3.11-slim

WORKDIR /app

COPY app/gateway/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY deploymind_core /app/deploymind_core
COPY validation /app/validation
COPY docker-compose.yml /app/docker-compose.yml
COPY app /app/app
COPY app/gateway/main.py /app/main.py

ENV PYTHONPATH=/app
ENV DEPLOYMIND_ROOT=/app

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

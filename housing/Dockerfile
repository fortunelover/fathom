FROM python:3.11-alpine
RUN apk add --no-cache tzdata
ENV TZ=Asia/Shanghai PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY core/ core/
COPY plugins/ plugins/
COPY web/ web/
COPY ai.py server.py run.py config.json ./
EXPOSE 8900
CMD ["python", "run.py", "serve", "--host", "0.0.0.0", "--port", "8900"]

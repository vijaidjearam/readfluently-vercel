FROM python:3.11-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Download Vosk small EN and FR models
RUN mkdir -p models && \
    curl -L -o en.zip https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip && \
    unzip -q en.zip -d models && rm en.zip && \
    curl -L -o fr.zip https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip && \
    unzip -q fr.zip -d models && rm fr.zip

COPY server.py .

ENV PORT=8765
EXPOSE 8765
CMD ["python", "server.py"]

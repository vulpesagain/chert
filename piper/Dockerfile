FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
 && rm -rf /var/lib/apt/lists/*
ENV PIPER_VOICE=en_GB-alan-medium
WORKDIR /voices
RUN pip install --no-cache-dir "piper-tts[http]" \
 && python3 -m piper.download_voices en_GB-alan-medium
EXPOSE 5000
CMD ["python3", "-m", "piper.http_server", "--host", "0.0.0.0", "--port", "5000", "--data-dir", "/voices", "-m", "en_GB-alan-medium"]

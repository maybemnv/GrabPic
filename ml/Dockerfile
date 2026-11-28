FROM python:3.11-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.10 /uv /usr/local/bin/uv

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 TORCH_HOME=/opt/grabpic/models
WORKDIR /opt/grabpic

COPY requirements.txt .
# Install CPU wheels at build time rather than during service startup.
RUN uv pip install --system --no-cache torch==2.2.2 torchvision==0.17.2 --index-url https://download.pytorch.org/whl/cpu \
    && uv pip install --system --no-cache -r requirements.txt
# Cache the pinned FaceNet weights so startup does not require a model download.
RUN python -c "from facenet_pytorch import InceptionResnetV1; InceptionResnetV1(pretrained='vggface2')" \
    && chmod -R a+rX /opt/grabpic/models

COPY processor.py server.py ./

RUN useradd --system --uid 10001 grabpic && mkdir -p /var/lib/grabpic \
    && chown grabpic:grabpic /var/lib/grabpic
USER grabpic
EXPOSE 8000
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]

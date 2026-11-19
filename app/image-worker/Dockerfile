ARG BASE_IMAGE=omniecho-benchmark-vllm:20261014
FROM ${BASE_IMAGE}

RUN python3 -m pip install --no-cache-dir --no-deps --target /opt/gamesparker-image/python \
    diffusers==0.36.0 transformers==4.57.6 accelerate==1.12.0 \
    huggingface-hub==0.36.0 tokenizers==0.22.2
ENV PYTHONPATH=/opt/gamesparker-image/python
COPY worker.py /opt/gamesparker-image/worker.py
ENTRYPOINT ["python3", "-u", "/opt/gamesparker-image/worker.py"]

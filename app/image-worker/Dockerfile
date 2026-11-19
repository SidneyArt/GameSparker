ARG BASE_IMAGE=omniecho-benchmark-vllm:20261014
FROM ${BASE_IMAGE}

RUN python3 -m pip install --no-cache-dir --no-deps --target /opt/gamesparker-image/python \
    diffusers==0.36.0 transformers==4.57.6 accelerate==1.12.0 \
    huggingface-hub==0.36.0 tokenizers==0.22.2
ENV PYTHONPATH=/opt/gamesparker-image/python
COPY --chmod=0644 worker.py /opt/gamesparker-image/worker.py
ENTRYPOINT ["python3", "-u", "/opt/gamesparker-image/worker.py"]

# The public NGC path pins the same Torch CUDA series as the deployed image worker.
# The NGC attention extensions are built against its original Torch ABI.
ARG TORCH_CU130=false
RUN if [ "$TORCH_CU130" = true ]; then \
      python3 -m pip install --no-cache-dir --no-deps --target /opt/gamesparker-image/python \
        --index-url https://download.pytorch.org/whl/cu130 torch==2.13.0+cu130 torchvision==0.28.0+cu130 \
      && python3 -m pip uninstall --yes --break-system-packages xformers flash-attn; \
    fi

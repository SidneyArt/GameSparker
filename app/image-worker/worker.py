import base64
import binascii
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from diffusers import AutoPipelineForImage2Image, AutoPipelineForText2Image, DPMSolverMultistepScheduler
from huggingface_hub import snapshot_download
from PIL import Image, ImageOps


MODEL = "stable-diffusion-v1-5/stable-diffusion-v1-5"
REVISION = "451f4fe16113bff5a5d2269ed5ad43b0592e9a14"
PNG_LIMIT = 24 * 1024**2
REQUEST_LIMIT = 24 * 1024**2
STYLE = "one game inventory item, 2D retro pixel art, isolated sprite, plain solid bright magenta background, centered, no text"
NEGATIVE = "text, logo, signature, frame, multiple objects, checkerboard, textured background, landscape"
CHAT_STYLES = {
    "image": "game art, no lettering or watermark",
    "transparent": "game art on a flat bright magenta background, no lettering or watermark",
    "sprite-sheet": "pixel art animation contact sheet, aligned cells in reading order, flat bright magenta background, no lettering or grid lines",
}


def load_pipelines():
    directory = snapshot_download(
        MODEL,
        revision=REVISION,
        allow_patterns=["*.json", "*.fp16.safetensors", "tokenizer/*.txt"],
    )
    text = AutoPipelineForText2Image.from_pretrained(
        directory, variant="fp16", torch_dtype=torch.float16, use_safetensors=True, local_files_only=True,
    ).to("cuda")
    text.scheduler = DPMSolverMultistepScheduler.from_config(text.scheduler.config)
    edit = AutoPipelineForImage2Image.from_pipe(text)
    return text, edit


def source_image(encoded, bound):
    data = base64.b64decode(encoded, validate=True)
    if not data or len(data) > PNG_LIMIT:
        raise ValueError("reference exceeds the image limit")
    with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as image:
        if image.width * image.height > 32 * 1024**2:
            raise ValueError("reference dimensions exceed the image limit")
        source = ImageOps.contain(ImageOps.exif_transpose(image).convert("RGBA"), (bound, bound), Image.Resampling.NEAREST)
    background = Image.new("RGB", (512, 512), (255, 0, 255))
    background.paste(source, ((512 - source.width) // 2, (512 - source.height) // 2), source)
    return background


class Request(BaseHTTPRequestHandler):
    def respond(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/health":
            self.respond(404, {"error": "Unknown endpoint"})
            return
        self.respond(200, {"model": MODEL, "revision": REVISION, "device": "cuda", "modes": ["generate", "edit"]})

    def do_POST(self):
        if self.path != "/image":
            self.respond(404, {"error": "Unknown endpoint"})
            return
        try:
            length = int(self.headers.get("content-length", "-1"))
            if not 0 < length <= REQUEST_LIMIT:
                self.respond(413, {"error": "Request exceeds the image limit"})
                return
            payload = json.loads(self.rfile.read(length))
            prompt, seed = payload["prompt"], payload["seed"]
            mode = payload["mode"]
            style = payload.get("style", "icon")
            if not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= 1600:
                raise ValueError("invalid prompt")
            if type(seed) is not int or not 0 <= seed < 2**32:
                raise ValueError("invalid seed")
            if mode not in ("generate", "edit") or (mode == "edit") != isinstance(payload.get("reference"), str):
                raise ValueError("expected a reference only for edit")
            if style != "icon" and style not in CHAT_STYLES:
                raise ValueError("invalid image style")
            reference = source_image(payload["reference"], 464 if style == "icon" else 512) if mode == "edit" else None
        except (binascii.Error, KeyError, TypeError, ValueError, OSError, Image.DecompressionBombError):
            self.respond(400, {"error": "Invalid image task"})
            return
        if not inference.acquire(blocking=False):
            self.respond(429, {"error": "The deployment_host image model is busy"})
            return
        try:
            arguments = {
                "prompt": f"{prompt.strip()}, {STYLE}" if style == "icon" else f"{CHAT_STYLES[style]}, {prompt.strip()}",
                "negative_prompt": NEGATIVE if style == "icon" else "text, logo, watermark, checkerboard",
                "num_inference_steps": 20,
                "guidance_scale": 6.5, "generator": torch.Generator(device="cuda").manual_seed(seed),
            }
            with torch.inference_mode():
                result = (edit(**arguments, image=reference, strength=0.35 if style == "sprite-sheet" else 0.55) if reference
                          else text(**arguments, width=512, height=512))
            if result.nsfw_content_detected and result.nsfw_content_detected[0]:
                self.respond(422, {"error": "The model rejected this generated image"})
                return
            output = io.BytesIO()
            result.images[0].save(output, format="PNG")
            self.respond(200, {"image": base64.b64encode(output.getvalue()).decode(),
                               "model": MODEL, "revision": REVISION, "seed": seed})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            print("Image inference failed:", type(error).__name__, str(error)[:220], flush=True)
            self.respond(500, {"error": "deployment_host image inference failed"})
        finally:
            inference.release()


if __name__ == "__main__":
    text, edit = load_pipelines()
    inference = threading.Lock()
    print("Ready:", MODEL, REVISION, torch.cuda.get_device_name(0), flush=True)
    ThreadingHTTPServer(("0.0.0.0", 7871), Request).serve_forever()

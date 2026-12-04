#!/usr/bin/env python3
"""
ReadFluently — Local Streaming Speech Server (v4, Vosk)
HTTP -> http://localhost:8080   WS -> ws://localhost:8765

Vosk decodes audio continuously and emits partial results while the child is
still speaking, so words are highlighted ~100-250 ms after being said.
The recogniser is constrained to the words of the current story (grammar),
which improves both speed and accuracy.
"""
import asyncio, json, logging, os, sys, threading, webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler
from pathlib import Path
import socketserver

try:
    import websockets
except ImportError:
    sys.exit("Missing: pip install websockets>=11.0")
try:
    from vosk import Model, KaldiRecognizer, SetLogLevel
except ImportError as exc:
    sys.exit(f"vosk could not be imported: {exc}\nRun: python -m pip install -r requirements.txt")

IS_CLOUD = "PORT" in os.environ
HTTP_HOST, HTTP_PORT = "localhost", 8080
WS_HOST = "0.0.0.0" if IS_CLOUD else "localhost"
WS_PORT = int(os.environ.get("PORT", 8765))
APP_DIR = Path(__file__).parent
MODEL_DIR = APP_DIR / "models"
SAMPLE_RATE = 16000
MODEL_NAMES = {
    "en": "vosk-model-small-en-us-0.15",
    "fr": "vosk-model-small-fr-0.22",
}

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s]  %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("readfluently")
SetLogLevel(-1)

MODELS = {}
for code, name in MODEL_NAMES.items():
    path = MODEL_DIR / name
    if path.exists():
        log.info(f"Loading Vosk model [{code}] {name} ...")
        MODELS[code] = Model(str(path))
    else:
        log.warning(f"Model for '{code}' not found at {path} (run start.bat to download)")
if not MODELS:
    sys.exit("No Vosk models found in ./models. Run start.bat to download them.")
log.info(f"Models ready: {', '.join(MODELS)}")

import re

def expand_grammar(words):
    out = set()
    for w in words:
        w = w.lower().replace("\u2019", "'").strip()
        if not w:
            continue
        # s'enroula -> s', enroula, and also the joined form senroula
        parts = [p for p in re.split(r"['\-]", w) if p]
        for p in parts:
            out.add(p)
            if w.count("'"):
                out.add(p + "'")
        out.add(w.replace("'", "").replace("-", ""))
    return sorted(out)

def make_recognizer(lang, grammar):
    model = MODELS.get(lang) or next(iter(MODELS.values()))
    if grammar:
        # Closed vocabulary = faster + more accurate. [unk] absorbs everything else.
        words = sorted(set(grammar)) + ["[unk]"]
        #rec = KaldiRecognizer(model, SAMPLE_RATE, json.dumps(sorted(set(grammar)) + ["[unk]"]))
        rec = KaldiRecognizer(model, SAMPLE_RATE, json.dumps(words, ensure_ascii=False))
    else:
        rec = KaldiRecognizer(model, SAMPLE_RATE)
    rec.SetWords(False)
    return rec


class Session:
    def __init__(self):
        self.lang = "en"
        self.grammar = []
        self.rec = make_recognizer(self.lang, self.grammar)
        self.emitted = 0          # words already sent from the current utterance
        self.last_partial = ""

    def rebuild(self):
        self.rec = make_recognizer(self.lang, self.grammar)
        self.emitted = 0
        self.last_partial = ""

    def feed(self, data):
        """Return (new_words, partial_text) for one audio chunk."""
        new_words, partial = [], ""
        if self.rec.AcceptWaveform(data):
            text = json.loads(self.rec.Result()).get("text", "")
            words = [w for w in text.split() if w != "[unk]"]
            new_words = words[self.emitted:]
            self.emitted = 0
            self.last_partial = ""
        else:
            partial = json.loads(self.rec.PartialResult()).get("partial", "")
            words = [w for w in partial.split() if w != "[unk]"]
            # Vosk may revise the tail; only emit words beyond what we already sent.
            if len(words) > self.emitted:
                new_words = words[self.emitted:]
                self.emitted = len(words)
            self.last_partial = partial
        return new_words, partial


async def ws_handler(ws):
    addr = getattr(ws, "remote_address", "?")
    log.info(f"WS client connected: {addr}")
    sess = Session()
    await ws.send(json.dumps({"type": "ready", "engine": "vosk"}))
    try:
        async for msg in ws:
            if isinstance(msg, str):
                try:
                    ctrl = json.loads(msg)
                except json.JSONDecodeError:
                    continue
                t = ctrl.get("type", "")
                if t == "language":
                    new_lang = ctrl.get("lang", "en")
                    if new_lang != sess.lang:
                        sess.lang = new_lang
                        sess.rebuild()
                        log.info(f"Language -> {sess.lang}")
                elif t == "grammar":
                    sess.grammar = [str(w).lower() for w in ctrl.get("words", []) if w]
                    sess.rebuild()
                    log.info(f"Grammar set: {len(set(sess.grammar))} unique words")
                elif t == "reset":
                    sess.rebuild()
                continue

            if len(msg) < 2:
                continue
            new_words, partial = sess.feed(bytes(msg))
            for w in new_words:
                await ws.send(json.dumps({"type": "word", "word": w}))
            if partial and not new_words:
                await ws.send(json.dumps({"type": "partial", "text": partial}))
    except websockets.exceptions.ConnectionClosed:
        log.info(f"WS client disconnected: {addr}")
    except Exception as exc:
        log.error(f"WS handler error: {exc}", exc_info=True)


class QuietHTTPHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def log_message(self, fmt, *args):
        pass


class ReuseTCPServer(socketserver.TCPServer):
    allow_reuse_address = True


def _run_http_server():
    with ReuseTCPServer((HTTP_HOST, HTTP_PORT), QuietHTTPHandler) as httpd:
        log.info(f"HTTP  -> http://{HTTP_HOST}:{HTTP_PORT}")
        httpd.serve_forever()


async def _health_check(connection, request):
    """Respond 200 OK to plain HTTP health checks (e.g. Render / HF Spaces)."""
    if request.headers.get("Upgrade", "").lower() != "websocket":
        return connection.respond(HTTPStatus.OK, "ReadFluently Vosk WS Server OK\n")
    return None


async def main():
    if not IS_CLOUD:
        threading.Thread(target=_run_http_server, daemon=True, name="http-server").start()
        log.info(f"HTTP  -> http://{HTTP_HOST}:{HTTP_PORT}")
        log.info("Open Chrome at: http://localhost:%d   (Ctrl+C to stop)", HTTP_PORT)
        await asyncio.sleep(1.0)
        webbrowser.open(f"http://localhost:{HTTP_PORT}")
    log.info(f"WS    -> ws://{WS_HOST}:{WS_PORT}")
    async with websockets.serve(
        ws_handler, WS_HOST, WS_PORT, max_size=2 ** 20, process_request=_health_check
    ):
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log.info("Server stopped.")
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import urllib.error
import urllib.request
from urllib.parse import unquote, urlparse


ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT.parent
ENV_PATH = PROJECT_ROOT / ".env"
USER_STATE_PATH = ROOT / "user_state.json"
AUDIO_ROOT = Path(r"D:\QuarkDownload\【D210】英语六级真题（1998～2025.6）+真题详解+听力+高频词汇\六级真题\01.2016-2025.6【新题型，按年份分类】（推荐用此版本打印）\听力")
AUDIO_SEARCH_ROOTS = [
    AUDIO_ROOT,
    PROJECT_ROOT.parent / "01.2016-2025.6【新题型，按年份分类】（推荐用此版本打印）",
]
DEFAULT_LLM_CONFIG = {
    "DEEPSEEK_BASE_URL": "https://api.deepseek.com",
    "DEEPSEEK_MODEL": "deepseek-v4-flash",
    "DEEPSEEK_API_KEY": "",
}
_AUDIO_INDEX = None


def build_audio_index():
    global _AUDIO_INDEX
    if _AUDIO_INDEX is not None:
        return _AUDIO_INDEX
    index = {}
    for root in AUDIO_SEARCH_ROOTS:
        if not root.exists():
            continue
        for path in root.rglob("*.mp3"):
            index.setdefault(path.name, path.resolve())
    _AUDIO_INDEX = index
    return index


def ensure_env():
    if not ENV_PATH.exists():
        save_env(DEFAULT_LLM_CONFIG)


def load_env():
    ensure_env()
    config = dict(DEFAULT_LLM_CONFIG)
    for line in ENV_PATH.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        config[key.strip()] = value.strip().strip('"').strip("'")
    for key, value in config.items():
        os.environ.setdefault(key, value)
    return config


def save_env(config):
    merged = dict(DEFAULT_LLM_CONFIG)
    if ENV_PATH.exists():
        for line in ENV_PATH.read_text(encoding="utf-8", errors="ignore").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                key, value = line.split("=", 1)
                merged[key.strip()] = value.strip().strip('"').strip("'")
    merged.update({key: value for key, value in config.items() if value is not None})
    content = "\n".join(
        [
            "# CET6 subjective grading config",
            "# OpenAI-compatible DeepSeek endpoint. API key intentionally left blank until configured.",
            f"DEEPSEEK_BASE_URL={merged['DEEPSEEK_BASE_URL']}",
            f"DEEPSEEK_MODEL={merged['DEEPSEEK_MODEL']}",
            f"DEEPSEEK_API_KEY={merged['DEEPSEEK_API_KEY']}",
            "",
        ]
    )
    ENV_PATH.write_text(content, encoding="utf-8")


def json_bytes(payload):
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


def load_user_state():
    if not USER_STATE_PATH.exists():
        return {"progress": {}, "history": []}
    try:
        data = json.loads(USER_STATE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {"progress": {}, "history": []}
    return {
        "progress": data.get("progress") if isinstance(data.get("progress"), dict) else {},
        "history": data.get("history") if isinstance(data.get("history"), list) else [],
    }


def save_user_state(payload):
    existing = load_user_state()
    progress = dict(existing.get("progress", {}))
    incoming_progress = payload.get("progress") if isinstance(payload.get("progress"), dict) else {}
    for key, value in incoming_progress.items():
        responses = value.get("examResponses") if isinstance(value, dict) and isinstance(value.get("examResponses"), dict) else {}
        if (
            key == "exam-2025.06-3"
            and "quick mock writing response for save testing" in responses.get("writing", "")
            and "quick translation response for save testing" in responses.get("translation", "")
        ):
            continue
        current = progress.get(key)
        incoming_time = value.get("updatedAt", "") if isinstance(value, dict) else ""
        current_time = current.get("updatedAt", "") if isinstance(current, dict) else ""
        if not current or incoming_time >= current_time:
            progress[key] = value

    history_by_id = {}
    for record in existing.get("history", []):
        if isinstance(record, dict):
            history_by_id[record.get("id") or f"{record.get('practiceId')}-{record.get('savedAt')}"] = record
    incoming_history = payload.get("history") if isinstance(payload.get("history"), list) else []
    for record in incoming_history:
        if not isinstance(record, dict):
            continue
        responses = record.get("examResponses") if isinstance(record.get("examResponses"), dict) else {}
        if (
            record.get("practiceId") == "exam-2025.06-3"
            and "quick mock writing response for save testing" in responses.get("writing", "")
            and "quick translation response for save testing" in responses.get("translation", "")
        ):
            continue
        key = record.get("id") or f"{record.get('practiceId')}-{record.get('savedAt')}"
        current = history_by_id.get(key)
        incoming_time = record.get("updatedAt") or record.get("savedAt") or ""
        current_time = (current or {}).get("updatedAt") or (current or {}).get("savedAt") or ""
        if not current or incoming_time >= current_time:
            history_by_id[key] = record

    history = sorted(history_by_id.values(), key=lambda item: item.get("savedAt", ""))[-500:]
    state = {
        "progress": progress,
        "history": history,
    }
    USER_STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    return state


def build_grading_messages(payload):
    task_type = payload.get("type", "writing")
    if task_type == "translation":
        rubric = (
            "你是大学英语六级翻译阅卷老师。请按六级翻译15分制的总体印象档次评分，不要按细项加总给分。"
            "评分档次：13-15分=译文准确表达原文意思，文字通顺，基本无语言错误；"
            "10-12分=基本表达原文意思，文字较通顺，有少量语言错误；"
            "7-9分=勉强表达原文意思，语言错误较多，其中一些影响理解；"
            "4-6分=仅表达一小部分原文意思，语言错误相当多，严重影响理解；"
            "1-3分=支离破碎，除个别词语或句子外大部分未表达原文意思；0分=未作答、完全不相关或只有极少无意义内容。"
            "请先判断档次，再在该档内给一个代表分。"
        )
        task_name = "翻译"
    else:
        rubric = (
            "你是大学英语六级作文阅卷老师。请按六级作文15分制的总体印象档次评分，不要按内容、结构、语言等细项加总给分。"
            "评分档次：14分档=切题，表达思想清楚，文字通顺、连贯，基本无语言错误；"
            "11分档=切题，表达思想清楚，文字连贯，但有少量语言错误；"
            "8分档=基本切题，有些地方表达不清，文字勉强连贯，语言错误较多，其中一些严重错误；"
            "5分档=基本切题，思想表达不清，连贯性差，有较多严重语言错误；"
            "2分档=条理不清，思路紊乱，语言支离破碎或大部分句子有错误；0分=未作答、完全跑题或只有几个孤立词。"
            "可在相邻档次之间用9、10、12、13等过渡分，但必须先说明档次依据。"
        )
        task_name = "作文"
    rubric += (
        "必须严格返回一个JSON对象，不要输出Markdown。字段："
        "score(0-15数字，可一位小数), band(档次，如'11分档'或'10-12分档'), level(中文等级), "
        "band_reason(为什么属于该档次，强调总体印象), strengths(数组，写得好的地方), problems(数组，主要问题), "
        "corrections(数组，每项含 original/error/revision/reason), revision_advice(数组，下一步修改建议), "
        "polished_version(字符串，保留学生原意的修改稿), brief_comment(字符串，总评)。"
        "反馈使用中文；涉及原句修改时保留英文。评分要严格贴近六级阅卷，优先判断整体档次，再给分。"
    )
    user = {
        "题型": task_name,
        "题目": payload.get("prompt", ""),
        "学生作答": payload.get("user_response", ""),
        "参考答案": payload.get("reference_answer", ""),
        "OCR解析": payload.get("analysis_text", "")[:5000],
    }
    return [
        {"role": "system", "content": rubric},
        {"role": "user", "content": json.dumps(user, ensure_ascii=False)},
    ]


def call_llm_grader(payload):
    config = load_env()
    api_key = config.get("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        return 400, {"error": "API KEY 未配置。请先在页面左侧 LLM 配置中保存 API KEY。"}

    base_url = config.get("DEEPSEEK_BASE_URL", DEFAULT_LLM_CONFIG["DEEPSEEK_BASE_URL"]).rstrip("/")
    model = config.get("DEEPSEEK_MODEL", DEFAULT_LLM_CONFIG["DEEPSEEK_MODEL"])
    request_body = {
        "model": model,
        "messages": build_grading_messages(payload),
        "temperature": 0.2,
        "stream": False,
        "max_tokens": 2200,
        "thinking": {"type": "disabled"},
    }
    data = json_bytes(request_body)
    request = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=data,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        return exc.code, {"error": f"LLM 请求失败：HTTP {exc.code}", "detail": detail}
    except Exception as exc:
        return 500, {"error": f"LLM 请求失败：{exc}"}

    parsed = json.loads(raw)
    content = parsed.get("choices", [{}])[0].get("message", {}).get("content", "")
    try:
        grading = json.loads(content)
    except json.JSONDecodeError:
        grading = {"brief_comment": content, "raw": content}
    return 200, {"grading": grading, "usage": parsed.get("usage", {}), "model": model}


class Cet6Handler(SimpleHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json_bytes(payload)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8", errors="replace") if length else "{}"
        return json.loads(raw or "{}")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/user-state":
            self.send_json(200, load_user_state())
            return
        if parsed.path == "/api/llm-config":
            config = load_env()
            self.send_json(
                200,
                {
                    "base_url": config.get("DEEPSEEK_BASE_URL", DEFAULT_LLM_CONFIG["DEEPSEEK_BASE_URL"]),
                    "model": config.get("DEEPSEEK_MODEL", DEFAULT_LLM_CONFIG["DEEPSEEK_MODEL"]),
                    "has_api_key": bool(config.get("DEEPSEEK_API_KEY", "").strip()),
                },
            )
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/user-state":
            self.send_json(200, save_user_state(self.read_json_body()))
            return
        if parsed.path == "/api/llm-config":
            payload = self.read_json_body()
            current = load_env()
            save_env(
                {
                    "DEEPSEEK_BASE_URL": payload.get("base_url") or current.get("DEEPSEEK_BASE_URL"),
                    "DEEPSEEK_MODEL": payload.get("model") or current.get("DEEPSEEK_MODEL"),
                    "DEEPSEEK_API_KEY": payload.get("api_key") if "api_key" in payload else current.get("DEEPSEEK_API_KEY", ""),
                }
            )
            config = load_env()
            self.send_json(
                200,
                {
                    "base_url": config.get("DEEPSEEK_BASE_URL"),
                    "model": config.get("DEEPSEEK_MODEL"),
                    "has_api_key": bool(config.get("DEEPSEEK_API_KEY", "").strip()),
                },
            )
            return
        if parsed.path == "/api/grade-subjective":
            status, payload = call_llm_grader(self.read_json_body())
            self.send_json(status, payload)
            return
        self.send_error(404, "Not found")

    def translate_path(self, path):
        parsed = urlparse(path)
        clean_path = unquote(parsed.path)
        if clean_path.startswith("/audio/"):
            name = clean_path.removeprefix("/audio/")
            target = build_audio_index().get(name)
            if target:
                return str(target)
        return str((ROOT / clean_path.lstrip("/")).resolve())

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()


def main():
    port = 8765
    print(f"Starting CET6 practice app at http://localhost:{port}")
    print("Audio mapped from:")
    for root in AUDIO_SEARCH_ROOTS:
        print(f"  {root}")
    ThreadingHTTPServer(("127.0.0.1", port), Cet6Handler).serve_forever()


if __name__ == "__main__":
    main()

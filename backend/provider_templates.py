"""Catalog of Cloud Providers and Local Servers templates (adapted from OpenMinis)."""

from __future__ import annotations

from fastapi import Depends

TEMPLATES: list[dict] = [
    # ── Cloud Providers ─────────────────────────────────────────────────────
    {
        "id": "deepseek",
        "name": "DeepSeek",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://platform.deepseek.com/api_keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.deepseek.com/v1", "append_v1": True, "region": None, "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.deepseek.com/anthropic", "append_v1": False, "region": None, "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "moonshot",
        "name": "Moonshot (Kimi)",
        "group": "cloud",
        "kind": "kimi",
        "key_url": "https://platform.kimi.ai/console/api-keys",
        "key_urls": {
            "global": "https://platform.kimi.ai/console/api-keys",
            "cn": "https://platform.kimi.com/console/api-keys",
        },
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.moonshot.ai/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.moonshot.ai/anthropic", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.moonshot.cn/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.moonshot.cn/anthropic", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.kimi.com/coding/v1", "append_v1": True, "region": "global", "plan": "coding", "plan_label": "Coding Plan"},
        ],
    },
    {
        "id": "zhipu",
        "name": "Zhipu GLM (Z.ai)",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://z.ai/manage-apikey/apikey-list",
        "key_urls": {
            "global": "https://z.ai/manage-apikey/apikey-list",
            "cn": "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys",
        },
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.z.ai/api/paas/v4", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.z.ai/api/anthropic", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.z.ai/api/coding/paas/v4", "append_v1": False, "region": "global", "plan": "coding", "plan_label": "Coding Plan"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://open.bigmodel.cn/api/paas/v4", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://open.bigmodel.cn/api/anthropic", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://open.bigmodel.cn/api/coding/paas/v4", "append_v1": False, "region": "cn", "plan": "coding", "plan_label": "Coding Plan"},
        ],
    },
    {
        "id": "bailian",
        "name": "Alibaba Bailian (DashScope)",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://bailian.console.aliyun.com/",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://dashscope-intl.aliyuncs.com/apps/anthropic", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://coding-intl.dashscope.aliyuncs.com/v1", "append_v1": True, "region": "global", "plan": "coding", "plan_label": "Coding Plan"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://dashscope.aliyuncs.com/apps/anthropic", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://coding.dashscope.aliyuncs.com/v1", "append_v1": True, "region": "cn", "plan": "coding", "plan_label": "Coding Plan"},
            {"kind": "voice", "protocol": "openai", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Voice", "markers": ["dashscope", "maas.aliyuncs.com"]},
        ],
    },
    {
        "id": "minimax",
        "name": "MiniMax",
        "group": "cloud",
        "kind": "anthropic",
        "key_url": "https://platform.minimax.io/user-center/basic-information/interface-key",
        "key_urls": {
            "global": "https://platform.minimax.io/user-center/basic-information/interface-key",
            "cn": "https://platform.minimaxi.com/user-center/basic-information/interface-key",
        },
        "endpoints": [
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.minimax.io/anthropic", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.minimax.io/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.minimaxi.com/anthropic", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.minimaxi.com/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "voice", "protocol": "openai", "base_url": "https://api.minimax.io/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Voice", "markers": ["minimax.io", "minimaxi.com"]},
        ],
    },
    {
        "id": "doubao",
        "name": "Doubao (Volcano Ark)",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://ark.volcengine.com/region:cn-beijing/apikey",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://ark.cn-beijing.volces.com/api/coding/v3", "append_v1": False, "region": "cn", "plan": "coding", "plan_label": "Coding Plan"},
            {"kind": "voice", "protocol": "openai", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Voice", "markers": ["volces.com"]},
        ],
    },
    {
        "id": "stepfun",
        "name": "StepFun",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://platform.stepfun.ai/interface-key",
        "key_urls": {
            "global": "https://platform.stepfun.ai/interface-key",
            "cn": "https://platform.stepfun.com/interface-key",
        },
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.stepfun.ai/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.stepfun.ai/step_plan/v1", "append_v1": True, "region": "global", "plan": "token", "plan_label": "Step Plan"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.stepfun.com/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.stepfun.com/step_plan/v1", "append_v1": True, "region": "cn", "plan": "token", "plan_label": "Step Plan"},
        ],
    },
    {
        "id": "xiaomi_mimo",
        "name": "Xiaomi MiMo",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://platform.xiaomimimo.com/#/console/api-keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.xiaomimimo.com/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://token-plan-cn.xiaomimimo.com/v1", "append_v1": True, "region": "cn", "plan": "token", "plan_label": "Token Plan"},
        ],
    },
    {
        "id": "siliconflow",
        "name": "SiliconFlow",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://cloud.siliconflow.cn/account/ak",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.siliconflow.com/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.siliconflow.cn/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "groq",
        "name": "Groq",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://console.groq.com/keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.groq.com/openai/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "mistral",
        "name": "Mistral AI",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://console.mistral.ai/api-keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.mistral.ai/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "together",
        "name": "Together AI",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://api.together.ai/settings/api-keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.together.xyz/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "fireworks",
        "name": "Fireworks AI",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://app.fireworks.ai/settings/users/api-keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.fireworks.ai/inference/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "cerebras",
        "name": "Cerebras",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://cloud.cerebras.ai/platform",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.cerebras.ai/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "opencode",
        "name": "OpenCode",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://opencode.ai/auth",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://opencode.ai/zen/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Zen"},
            {"kind": "chat", "protocol": "openai", "base_url": "https://opencode.ai/zen/go/v1", "append_v1": True, "region": "global", "plan": "coding", "plan_label": "Go"},
        ],
    },
    {
        "id": "nvidia",
        "name": "NVIDIA NIM",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://build.nvidia.com/settings/api-keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://integrate.api.nvidia.com/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "huggingface",
        "name": "Hugging Face",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://huggingface.co/settings/tokens",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://router.huggingface.co/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "modelscope",
        "name": "ModelScope",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://modelscope.cn/my/myaccesstoken",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api-inference.modelscope.cn/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "qianfan",
        "name": "Baidu Qianfan",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://console.bce.baidu.com/qianfan/ais/console/apiKey",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://qianfan.baidubce.com/v2", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    {
        "id": "longcat",
        "name": "Meituan LongCat",
        "group": "cloud",
        "kind": "openai",
        "key_url": "https://longcat.chat/platform/api_keys",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "https://api.longcat.chat/openai/v1", "append_v1": True, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
            {"kind": "chat", "protocol": "anthropic", "base_url": "https://api.longcat.chat/anthropic", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Pay as you go"},
        ],
    },
    # ── Voice-tagged templates ──────────────────────────────────────────────
    {
        "id": "elevenlabs",
        "name": "ElevenLabs",
        "group": "cloud",
        "kind": "openai",
        "voice_only": True,
        "key_url": "https://elevenlabs.io/app/settings/api-keys",
        "endpoints": [
            {"kind": "voice", "protocol": "openai", "base_url": "https://api.elevenlabs.io", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Voice", "markers": ["elevenlabs.io"]},
        ],
    },
    {
        "id": "fish_audio",
        "name": "Fish Audio",
        "group": "cloud",
        "kind": "openai",
        "voice_only": True,
        "key_url": "https://fish.audio/app/api-keys/",
        "endpoints": [
            {"kind": "voice", "protocol": "openai", "base_url": "https://api.fish.audio/compat/v1", "append_v1": True, "region": "global", "plan": "payg", "plan_label": "Voice", "markers": ["fish.audio"]},
        ],
    },
    {
        "id": "deepgram",
        "name": "Deepgram",
        "group": "cloud",
        "kind": "openai",
        "voice_only": True,
        "key_url": "https://console.deepgram.com/",
        "endpoints": [
            {"kind": "voice", "protocol": "openai", "base_url": "https://api.deepgram.com", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Voice", "markers": ["deepgram.com"]},
        ],
    },
    {
        "id": "azure_tts",
        "name": "Azure TTS",
        "group": "cloud",
        "kind": "openai",
        "voice_only": True,
        "key_url": "https://portal.azure.com/",
        "endpoints": [
            {"kind": "voice", "protocol": "openai", "base_url": "https://eastus.tts.speech.microsoft.com", "append_v1": False, "region": "global", "plan": "payg", "plan_label": "Voice", "markers": ["tts.speech.microsoft.com"]},
        ],
    },
    {
        "id": "iflytek",
        "name": "iFlytek (Xunfei)",
        "group": "cloud",
        "kind": "openai",
        "voice_only": True,
        "key_url": "https://console.xfyun.cn/",
        "endpoints": [
            {"kind": "voice", "protocol": "openai", "base_url": "https://iat-api.xfyun.cn", "append_v1": False, "region": "cn", "plan": "payg", "plan_label": "Voice", "markers": ["xfyun.cn"]},
        ],
    },
    # ── Local Servers ───────────────────────────────────────────────────────
    {
        "id": "ollama",
        "name": "Ollama",
        "group": "local",
        "kind": "openai",
        "allow_empty_key": True,
        "allow_http": True,
        "key_url": "https://ollama.com/",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "http://localhost:11434/v1", "append_v1": True, "region": None, "plan": "local", "plan_label": "Локальный сервер"},
        ],
    },
    {
        "id": "lmstudio",
        "name": "LM Studio",
        "group": "local",
        "kind": "openai",
        "allow_empty_key": True,
        "allow_http": True,
        "key_url": "https://lmstudio.ai/",
        "endpoints": [
            {"kind": "chat", "protocol": "openai", "base_url": "http://localhost:1234/v1", "append_v1": True, "region": None, "plan": "local", "plan_label": "Локальный сервер"},
        ],
    },
]

TEMPLATES_BY_ID = {t["id"]: t for t in TEMPLATES}


def get_template(template_id: str) -> dict | None:
    return TEMPLATES_BY_ID.get(template_id)


def init(c):
    pass


def install(app, db, owner):
    @app.get("/api/provider-templates")
    def list_templates(auth=Depends(owner)):
        return {
            "cloud": [t for t in TEMPLATES if t["group"] == "cloud"],
            "local": [t for t in TEMPLATES if t["group"] == "local"],
            "all": TEMPLATES,
        }

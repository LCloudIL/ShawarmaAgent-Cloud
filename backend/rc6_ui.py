"""Seeded fixture for the RC6 Chromium E2E suite (RichMarkdown, Thinking, Tools, AskCard, MemoryRevoker, Usage)."""

from contextlib import contextmanager
import json
import os
from sqlalchemy import text


@contextmanager
def rc6_ui(m, tmp, redis):
    prev_compute = os.environ.get("ENABLE_COMPUTE")
    os.environ["ENABLE_COMPUTE"] = "1"
    rich_answer = (
        "Hey! Here is a full breakdown of the formula, the Python calculation, and the diagram:\n\n"
        "$$E = mc^2 + \\frac{p^2}{2m}$$\n\n"
        "```mermaid\n"
        "graph LR\n"
        "  A[Request] --> B[ModelGroup]\n"
        "  B --> C[Answer + Cache]\n"
        "```\n\n"
        "```python\n"
        "print('ShawarmaAgentCLOUD RC8 Linux')\n"
        "```\n\n"
        "```html-widget\n"
        "<div style='padding:10px;border-radius:10px;background:#eef6ff;font-family:sans-serif'>"
        "<b>Interactive RC8 counter:</b> "
        "<button id='b' onclick='this.innerText=Number(this.innerText)+1'>1</button></div>\n"
        "```\n"
    )
    tool_events = [
        {"step": 1, "name": "run_python", "status": "done", "ok": True, "duration_ms": 184, "preview": "exit_code: 0 · Sum=150 · chart.png saved"},
        {"step": 2, "name": "run_shell", "status": "done", "ok": True, "duration_ms": 22, "preview": "data.csv\nchart.png"},
        {"step": 3, "name": "calculate", "status": "done", "ok": True, "duration_ms": 8, "preview": "42"},
    ]
    with m.db.begin() as c:
        c.execute(text("INSERT INTO chats(id,title) VALUES('rc6demo','RC6 feature demo')"))
        c.execute(
            text(
                """INSERT INTO jobs(id,chat_id,prompt,status,result,thinking,tool_events,meta)
                VALUES('rc6job1','rc6demo','Show a formula, a diagram, and a widget','done',:res,:th,CAST(:ev AS jsonb),CAST(:meta AS jsonb))"""
            ),
            {
                "res": rich_answer,
                "th": "Step 1: Checked Einstein's formula.\nStep 2: Drew the ModelGroup routing diagram.\nStep 3: Built an interactive HTML widget.",
                "ev": json.dumps(tool_events, ensure_ascii=False),
                "meta": json.dumps({"fallback_used": True, "model": "claude-sonnet-4-6"}, ensure_ascii=False),
            },
        )
        c.execute(
            text(
                """INSERT INTO ask_cards(id,chat_id,job_id,question,options_json,multi_select,allow_custom)
                VALUES('rc6card1','rc6demo','rc6job1','Which report format should I make?',:opts,false,true)"""
            ),
            {"opts": json.dumps([{"label": "PDF report", "description": "Ready to print"}, {"label": "Markdown", "description": "For Obsidian"}], ensure_ascii=False)},
        )
        c.execute(
            text(
                """INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant)
                VALUES('rc6mem1','rc6demo','memory','Communication tone','Friendly and informal',true,false)"""
            )
        )
        c.execute(
            text(
                """INSERT INTO memory_events(id,chat_id,job_id,entry_id,title,body,action)
                VALUES('rc6mev1','rc6demo','rc6job1','rc6mem1','Communication tone','Friendly and informal','created')"""
            )
        )
        c.execute(
            text(
                """INSERT INTO model_usage(chat_id,profile,provider,model,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens,input_rate,output_rate,cost)
                VALUES
                ('rc6demo','default','anthropic','claude-sonnet-4-6',25000,1200,5000,20000,3,15,0.093),
                ('rc6demo','default','openai','gpt-4o-mini',8000,600,0,0,0.15,0.6,0.0015)"""
            )
        )
        # Seed a running Watch job with live CDP frame to verify RC7 Watch UI in Chromium
        import base64, io
        from PIL import Image, ImageDraw
        img = Image.new("RGB", (640, 380), (245, 248, 255))
        d = ImageDraw.Draw(img)
        d.rectangle([24, 24, 616, 72], fill=(0, 122, 255))
        d.rectangle([24, 96, 400, 136], outline=(180, 190, 210), width=2)
        d.rectangle([24, 152, 400, 192], outline=(180, 190, 210), width=2)
        d.rectangle([24, 212, 160, 252], fill=(52, 199, 89))
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80)
        b64_img = base64.b64encode(buf.getvalue()).decode()
        c.execute(
            text(
                """INSERT INTO jobs(id,chat_id,prompt,status,phase)
                VALUES('rc7watch1','rc6demo','/browse demo_flow','running','Browser · manual control')"""
            )
        )
        c.execute(
            text(
                """INSERT INTO pilot_runs(job_id,name,log)
                VALUES('rc7watch1','Account sign-in',CAST(:lg AS jsonb))"""
            ),
            {"lg": json.dumps(["Page opened · github.com", "Owner has control"], ensure_ascii=False)},
        )
        c.execute(
            text(
                """INSERT INTO pilot_watch(job_id,pause,frame,live_frame)
                VALUES('rc7watch1',true,CAST(:fr AS jsonb),CAST(:lf AS jsonb))"""
            ),
            {
                "fr": json.dumps(
                    {
                        "step": 2,
                        "manual": True,
                        "index": 1,
                        "total": 4,
                        "next": "click",
                        "host": "github.com",
                        "url": "https://github.com/login",
                        "tabs": 2,
                        "current": 0,
                        "expires_in": 285,
                        "cdp": True,
                        "frame": b64_img,
                    }
                ),
                "lf": json.dumps(
                    {
                        "frame": b64_img,
                        "host": "github.com",
                        "url": "https://github.com/login",
                        "ts": 1765785000000,
                        "cdp": True,
                    }
                ),
            },
        )
    try:
        yield
    finally:
        if prev_compute is None:
            os.environ.pop("ENABLE_COMPUTE", None)
        else:
            os.environ["ENABLE_COMPUTE"] = prev_compute

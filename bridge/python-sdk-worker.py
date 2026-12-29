"""Optional worker bridging the Chrome Side Panel to the google-antigravity Python SDK."""

import asyncio
import json
import sys


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


async def main() -> None:
    raw = sys.stdin.readline()
    if not raw:
        return
    start_msg = json.loads(raw)

    try:
        from google.antigravity import Agent, LocalAgentConfig
    except ImportError as exc:
        emit(
            {
                "type": "error",
                "error": (
                    "google-antigravity Python SDK is not installed. "
                    f"Run `pip install google-antigravity` first. ({exc})"
                ),
            }
        )
        return

    system_prompt = start_msg.get("systemPrompt", "")
    prompt = start_msg.get("prompt", "")

    config = LocalAgentConfig(system_instructions=system_prompt)
    async with Agent(config) as agent:
        response = await agent.chat(prompt)
        async for token in response:
            emit({"type": "delta", "text": str(token)})


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as exc:  # noqa: BLE001
        emit({"type": "error", "error": str(exc)})
        sys.exit(1)

"""Validate Axercise tools with Hermes' installed MCP client; no model calls."""
import asyncio
import json
import sys
from pathlib import Path

import yaml
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parents[1]


async def main():
    for agent in ("hermes", "secretary", "developer"):
        cfg = yaml.safe_load((ROOT / ".axercise" / "hermes" / agent / "config.yaml").read_text(encoding="utf-8"))
        server = cfg["mcp_servers"]["axercise"]
        params = StdioServerParameters(command=server["command"], args=server["args"], env=server["env"])
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                tools = await client.list_tools()
                names = {tool.name for tool in tools.tools}
                assert "tasks_create" in names and "calendar_create" in names
                assert {"learning_list", "learning_read", "learning_search", "learning_save", "learning_link"} <= names
                assert {"reminders_list", "reminders_update"} <= names
                assert {"library_list", "library_read", "library_save", "library_trash"} <= names
                assert {"briefings_list", "briefings_read", "briefings_generate", "briefings_settings"} <= names
                briefing = await client.call_tool("briefings_list", {})
                assert not briefing.is_error
                saved = await client.call_tool("library_list", {"limit": 1})
                assert not saved.is_error
                task_update = next(tool for tool in tools.tools if tool.name == "tasks_update")
                assert task_update.input_schema["properties"]["calendarEnabled"]["type"] == "boolean"
                learning = await client.call_tool("learning_list", {"kind": "courses"})
                assert not learning.is_error
                reminders = await client.call_tool("reminders_list", {})
                assert not reminders.is_error
                assert ("agent_delegate" in names) == (agent == "hermes")
        teams_server = cfg["mcp_servers"]["msteams"]
        teams_params = StdioServerParameters(command=teams_server["command"], args=teams_server["args"], env=teams_server["env"])
        async with stdio_client(teams_params) as (read, write):
            async with ClientSession(read, write) as client:
                await client.initialize()
                t_tools = await client.list_tools()
                t_names = {tool.name for tool in t_tools.tools}
                assert {"msteams_status", "msteams_alerts_list", "msteams_alerts_scan", "msteams_alerts_update", "msteams_teams_list", "msteams_messages_read"} <= t_names
                status_res = await client.call_tool("msteams_status", {})
                assert not status_res.is_error
                alerts_res = await client.call_tool("msteams_alerts_list", {})
                assert not alerts_res.is_error
                print(json.dumps({"agent": agent, "tools": len(names), "msteams_tools": len(t_names), "mcp_client": "passed"}), flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception:
        print("MCP client validation failed; inspect the local transport configuration.", file=sys.stderr)
        sys.exit(1)

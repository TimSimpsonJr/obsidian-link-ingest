"""Check availability of Ollama and SearXNG services."""
import json
import subprocess
import sys
import urllib.request
import urllib.error


def check_ollama() -> dict:
    """Check if Ollama is running and has models available."""
    try:
        result = subprocess.run(
            ["ollama", "list"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if result.returncode != 0:
            return {"available": False, "error": "ollama list failed"}

        models = []
        for line in result.stdout.strip().split("\n")[1:]:  # Skip header
            if line.strip():
                models.append(line.split()[0])

        return {"available": True, "models": models}
    except FileNotFoundError:
        return {"available": False, "error": "ollama not installed"}
    except subprocess.TimeoutExpired:
        return {"available": False, "error": "ollama timeout"}
    except Exception as e:
        return {"available": False, "error": str(e)}


def check_searxng(url: str = "http://localhost:8888") -> dict:
    """Check if SearXNG is reachable."""
    try:
        req = urllib.request.Request(
            f"{url}/healthz",
            headers={"Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                return {"available": True, "url": url}
            return {"available": False, "error": f"HTTP {resp.status}"}
    except Exception as e:
        return {"available": False, "error": str(e)}


def detect_tier(searxng_url: str = "http://localhost:8888") -> dict:
    """Detect current service tier."""
    ollama = check_ollama()
    searxng = check_searxng(searxng_url)

    if ollama["available"] and searxng["available"]:
        tier = "full"
    elif ollama["available"]:
        tier = "mid"
    else:
        tier = "base"

    return {
        "tier": tier,
        "ollama": ollama,
        "searxng": searxng,
    }


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8888"
    print(json.dumps(detect_tier(url)))

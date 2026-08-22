from __future__ import annotations

import ipaddress


# Clash-compatible TUN/Fake-IP DNS commonly uses the IANA benchmarking range.
# Trust it only for the exact HTTPS hosts built into the administrator UI. A
# custom hostname resolving to the same range remains blocked.
FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")
TRUSTED_MODEL_API_HOSTS = frozenset(
    {
        "api.openai.com",
        "api.deepseek.com",
        "openrouter.ai",
        "generativelanguage.googleapis.com",
        "dashscope.aliyuncs.com",
        "ark.cn-beijing.volces.com",
        "api.moonshot.cn",
        "open.bigmodel.cn",
        "api.siliconflow.cn",
        "api.groq.com",
    }
)


def is_permitted_model_address(
    *,
    host: str,
    scheme: str,
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    if address.is_global:
        return True
    normalized_host = host.rstrip(".").lower()
    return (
        scheme.lower() == "https"
        and normalized_host in TRUSTED_MODEL_API_HOSTS
        and isinstance(address, ipaddress.IPv4Address)
        and address in FAKE_IP_NETWORK
    )

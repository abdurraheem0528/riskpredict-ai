"""Private Azure storage only; no local/public fallback, no keys or SAS."""

import os
import re
from functools import lru_cache
from uuid import UUID

from api.core.errors import Problem


def unavailable():
    return Problem(503, "document_storage_unavailable", "Private document storage is unavailable; try again later.")


def object_name(workspace: UUID, user: UUID, file: UUID) -> str:
    return f"agent-files/{workspace}/{user}/{file}"


@lru_cache(maxsize=1)
def store():
    account = os.getenv("AGENT_BLOB_ACCOUNT", "")
    name = os.getenv("AGENT_BLOB_CONTAINER", "riskpredict-agent-private")
    if not re.fullmatch(r"[a-z0-9]{3,24}", account) or not re.fullmatch(
        r"[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]", name
    ):
        raise unavailable()
    try:
        from azure.identity import ManagedIdentityCredential
        from azure.storage.blob import ContainerClient

        client = ContainerClient(
            f"https://{account}.blob.core.windows.net",
            name,
            credential=ManagedIdentityCredential(client_id=os.getenv("AGENT_BLOB_IDENTITY_CLIENT_ID") or None),
            retry_total=1,
            connection_timeout=3,
            read_timeout=6,
        )
        return AzureStore(client)
    except (ImportError, ValueError, OSError):
        raise unavailable() from None


class AzureStore:
    def __init__(self, client):
        self.client = client

    def put(self, key, data):
        from azure.core.exceptions import AzureError

        try:
            props = self.client.get_container_properties(timeout=5)
            if getattr(props, "public_access", None):
                raise unavailable()
            self.client.upload_blob(key, data, overwrite=False, timeout=8, max_concurrency=1)
        except (AzureError, OSError):
            raise unavailable() from None

    def delete(self, key):
        from azure.core.exceptions import AzureError, ResourceNotFoundError

        try:
            self.client.delete_blob(key, timeout=5)
        except ResourceNotFoundError:
            return
        except (AzureError, OSError):
            raise unavailable() from None

"""Operator-only provisioning for the exact reviewed Authentik 2026.8.7 model contract.
Executed inside the existing Authentik server's ak shell by the root operator.
Creates only a new dedicated application/provider/mappings/binding; never edits existing objects.
The generated credential-bearing JSON line MUST be captured in a root-private file, not printed.
"""
import json
import os
import re
from urllib.parse import urlsplit
from django.db import transaction
from authentik.core.models import Application, Provider, User
from authentik.crypto.models import CertificateKeyPair
from authentik.flows.models import Flow
from authentik.policies.models import PolicyBinding
from authentik.providers.oauth2.models import (
    OAuth2Provider, ScopeMapping, ClientType, GrantType, IssuerMode,
    SubModes, RedirectURI, RedirectURIMatchingMode,
)

def provision():
    name = "Sport Journal MCP OAuth Synthetic"
    slug = "sport-journal-mcp-oauth-synthetic"
    prefix = "Sport Journal MCP Synthetic:"
    origin = os.environ["SPORT_AUTH_ORIGIN"].rstrip("/")
    resource = os.environ["SPORT_RESOURCE"]
    owner = os.environ["SPORT_OWNER_USERNAME"]
    callback = os.environ.get("SPORT_CHATGPT_CALLBACK", "")
    certificate = os.environ.get("SPORT_SIGNING_CERT", "authentik Self-signed Certificate")
    for value in (origin, resource):
        u = urlsplit(value)
        if u.scheme != "https" or not u.hostname or u.username or u.password or u.query or u.fragment:
            raise ValueError("Invalid HTTPS URI")
    if len(resource)>255 or not all(0x20<=ord(ch)<=0x7e for ch in resource):
        raise ValueError("Invalid OAuth client identifier")
    if urlsplit(origin).path or urlsplit(resource).path != "/mcp":
        raise ValueError("Expected HTTPS origin and /mcp resource")
    if callback and not re.fullmatch(r"https://chatgpt\.com/(?:connector_platform_oauth_redirect|connector/oauth/[A-Za-z0-9_-]+)", callback):
        raise ValueError("Use exact ChatGPT callback shown by connector settings")
    probe_callback = "http://127.0.0.1:4319/callback"
    scope_names = ["openid", "offline_access", "sport:mcp:synthetic", "sport:read:training",
                   "sport:read:wellness", "sport:read:assessment", "sport:read:specialist"]
    with transaction.atomic():
        if Application.objects.filter(slug=slug).exists() or Provider.objects.filter(name=name).exists() or OAuth2Provider.objects.filter(client_id=resource).exists() or ScopeMapping.objects.filter(name__startswith=prefix).exists():
            raise ValueError("Dedicated objects already exist; do not overwrite")
        user = User.objects.get(username=owner, is_active=True)
        if user.type not in ("internal", "external"):
            raise ValueError("Select an existing human owner, not a service identity")
        authz = Flow.objects.get(slug="default-provider-authorization-explicit-consent")
        invalidation = Flow.objects.get(slug="default-provider-invalidation-flow")
        key = CertificateKeyPair.objects.get(name=certificate)
        if not key.key_data:
            raise ValueError("Signing certificate has no private key")
        # No claims override: in particular never customize sub, iss or aud.
        mappings = [
            ScopeMapping.objects.create(
                name=f"{prefix} {scope}", scope_name=scope,
                expression="return {}", description=f"Sport Journal synthetic read-only pilot: {scope}"
            ) for scope in scope_names
        ]
        provider = OAuth2Provider(
            name=name, authorization_flow=authz, invalidation_flow=invalidation,
            client_type=ClientType.CONFIDENTIAL, client_id=resource,
            grant_types=[GrantType.AUTHORIZATION_CODE, GrantType.REFRESH_TOKEN],
            issuer_mode=IssuerMode.PER_PROVIDER, sub_mode=SubModes.USER_UUID,
            signing_key=key, access_code_validity="minutes=2",
            access_token_validity="minutes=10", refresh_token_validity="hours=1",
            include_claims_in_id_token=False,
        )
        provider.redirect_uris = [RedirectURI(matching_mode=RedirectURIMatchingMode.STRICT, url=u) for u in [probe_callback]+([callback] if callback else [])]
        # Authentik's nullable optional relations (including brand-selected authentication flow)
        # are not necessarily blank=True in its model. Keep them unset, not overridden.
        optional = [field.name for field in provider._meta.fields if (field.null or field.auto_created) and getattr(provider, field.attname, None) is None]
        provider.full_clean(exclude=optional)
        provider.save()
        provider.property_mappings.set(mappings)
        application = Application.objects.create(name=name,slug=slug,provider=provider,policy_engine_mode="all")
        PolicyBinding.objects.create(target=application,user=user,order=0,enabled=True,negate=False,failure_result=False)
        if application.bindings.count() != 1 or provider.jwt_federation_providers.exists() or provider.jwt_federation_sources.exists():
            raise ValueError("Unexpected policy/federation")
        cfg = {
            "mode":"synthetic","binding":"authentik-static-resource",
            "issuer":f"{origin}/application/o/{slug}/",
            "resource":resource,
            "introspectionEndpoint":f"{origin}/application/o/introspect/",
            "userinfoEndpoint":f"{origin}/application/o/userinfo/",
            "clientId":resource,"clientSecret":provider.client_secret,
            "ownerSubject":str(user.uuid),"listenPort":4318,
        }
    print("SPORT_CONFIG_JSON="+json.dumps(cfg,separators=(",",":")))

try:
    provision()
except Exception as exc:
    # Do not echo validation errors or database details that could contain secrets.
    print("SPORT_AUTHENTIK_PROVISION=HOLD "+type(exc).__name__)
    raise SystemExit(1)

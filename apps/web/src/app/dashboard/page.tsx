"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import {
  createBundle,
  createContract,
  createTenant,
  createTenantInvite,
  downloadBundleZip,
  listBundles,
  listContracts,
  listTenantMembers,
  listTenants,
  removeTenantMember,
  revokeTenantInvite,
  updateTenantMemberRole,
  type BundleSummary,
  type ContractSummary,
  type TenantInviteSummary,
  type TenantMemberSummary,
  type TenantSummary,
} from "@/lib/api";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export default function DashboardPage() {
  const router = useRouter();
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<string>("");
  const [members, setMembers] = useState<TenantMemberSummary[]>([]);
  const [invites, setInvites] = useState<TenantInviteSummary[]>([]);
  const [contracts, setContracts] = useState<ContractSummary[]>([]);
  const [bundles, setBundles] = useState<BundleSummary[]>([]);
  const [selectedTools, setSelectedTools] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const [tenantSlug, setTenantSlug] = useState("");
  const [tenantName, setTenantName] = useState("");

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member");
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const [contractName, setContractName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [allowedHosts, setAllowedHosts] = useState("");
  const [specContent, setSpecContent] = useState("");

  const [bundleSlug, setBundleSlug] = useState("");
  const [bundleName, setBundleName] = useState("");
  const [bundleTransport, setBundleTransport] = useState<"http" | "stdio">(
    "http",
  );

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setError("Supabase Auth is not configured.");
      return;
    }
    void supabase.auth
      .getUser()
      .then(async ({ data: userData, error: userError }) => {
        if (userError || !userData.user) {
          router.push("/login");
          return;
        }
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token ?? null;
        setAccessToken(token);
        setUserId(userData.user.id);
        setUserEmail(userData.user.email ?? null);
        if (!token) {
          router.push("/login");
          return;
        }
        try {
          const items = await listTenants(token);
          setTenants(items);
          if (items[0]) {
            setSelectedTenant(items[0].slug);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
  }, [router]);

  useEffect(() => {
    if (!accessToken || !selectedTenant) return;
    setSelectedTools(new Set());
    setLastInviteUrl(null);
    void Promise.all([
      listTenantMembers(accessToken, selectedTenant),
      listContracts(accessToken, selectedTenant),
      listBundles(accessToken, selectedTenant),
    ])
      .then(([team, nextContracts, nextBundles]) => {
        setMembers(team.members);
        setInvites(team.invites);
        setContracts(nextContracts);
        setBundles(nextBundles);
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  }, [accessToken, selectedTenant]);

  async function handleSignOut() {
    const supabase = getSupabaseBrowserClient();
    if (supabase) {
      await supabase.auth.signOut({ scope: "local" });
    }
    router.push("/login");
    router.refresh();
  }

  async function handleCreateTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken) return;
    setError(null);
    setStatus(null);
    try {
      const tenant = await createTenant(accessToken, {
        slug: tenantSlug,
        name: tenantName,
      });
      setTenants((prev) => [...prev, tenant]);
      setSelectedTenant(tenant.slug);
      setTenantSlug("");
      setTenantName("");
      setStatus(`Created organization '${tenant.slug}'.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function refreshTeam() {
    if (!accessToken || !selectedTenant) return;
    const team = await listTenantMembers(accessToken, selectedTenant);
    setMembers(team.members);
    setInvites(team.invites);
  }

  async function handleInviteMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    setLastInviteUrl(null);
    try {
      const result = await createTenantInvite(accessToken, selectedTenant, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      const url = `${window.location.origin}/invite/accept?token=${encodeURIComponent(result.token)}`;
      setLastInviteUrl(url);
      setInviteEmail("");
      setInviteRole("member");
      await refreshTeam();
      setStatus(
        `Invite created for ${result.invite.email}. Copy the link below to share.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRevokeInvite(inviteId: number) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await revokeTenantInvite(accessToken, selectedTenant, inviteId);
      await refreshTeam();
      setStatus("Pending invite revoked.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleChangeMemberRole(
    memberId: number,
    nextRole: "owner" | "admin" | "member",
  ) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await updateTenantMemberRole(
        accessToken,
        selectedTenant,
        memberId,
        nextRole,
      );
      await refreshTeam();
      setStatus("Member role updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRemoveMember(member: TenantMemberSummary) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await removeTenantMember(accessToken, selectedTenant, member.id);
      if (member.userId === userId) {
        const nextTenants = await listTenants(accessToken);
        setTenants(nextTenants);
        setSelectedTenant(nextTenants[0]?.slug ?? "");
        setMembers([]);
        setInvites([]);
        setStatus("You left the organization.");
        return;
      }
      await refreshTeam();
      setStatus("Member removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCreateContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      const hosts = allowedHosts
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean);
      const contract = await createContract(accessToken, selectedTenant, {
        name: contractName,
        baseUrl,
        allowedHosts: hosts,
        specContent,
        sourceKind: "paste",
        strict: true,
      });
      const updated = await listContracts(accessToken, selectedTenant);
      setContracts(updated);
      setContractName("");
      setBaseUrl("");
      setAllowedHosts("");
      setSpecContent("");
      setStatus(
        `Compiled and saved '${contract.name}' (${contract.latestRevision?.toolCount ?? 0} tools).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCreateBundle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    const tools = [...selectedTools].map((key) => {
      const sep = key.indexOf("::");
      return {
        contract: key.slice(0, sep),
        tool: key.slice(sep + 2),
      };
    });
    if (tools.length === 0) {
      setError("Select at least one compiled tool for the bundle.");
      return;
    }
    try {
      const result = await createBundle(accessToken, selectedTenant, {
        slug: bundleSlug,
        name: bundleName,
        maxTools: 40,
        transport: bundleTransport,
        tools,
      });
      const updated = await listBundles(accessToken, selectedTenant);
      setBundles(updated);
      setBundleSlug("");
      setBundleName("");
      setSelectedTools(new Set());
      setStatus(`Saved bundle '${result.bundle.slug}'.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function toggleTool(contractName: string, toolName: string) {
    const key = `${contractName}::${toolName}`;
    setSelectedTools((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const activeTenant = tenants.find((t) => t.slug === selectedTenant);
  const canManageInvites =
    activeTenant?.role === "owner" || activeTenant?.role === "admin";
  const isOwner = activeTenant?.role === "owner";

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          {userEmail ? (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Signed in as {userEmail}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/settings"
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
          >
            Settings &amp; Password
          </Link>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
          >
            Sign out
          </button>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
        >
          {error}
        </p>
      ) : null}
      {status ? (
        <p
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
        >
          {status}
        </p>
      ) : null}

      <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
        <h2 className="text-lg font-medium">Organizations</h2>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="tenant-select" className="text-sm font-medium">
            Active organization
          </label>
          <select
            id="tenant-select"
            value={selectedTenant}
            onChange={(event) => setSelectedTenant(event.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          >
            <option value="">Select an organization</option>
            {tenants.map((tenant) => (
              <option key={tenant.slug} value={tenant.slug}>
                {tenant.name} ({tenant.slug})
              </option>
            ))}
          </select>
          {activeTenant ? (
            <span className="rounded-full border border-neutral-300 px-2.5 py-0.5 text-xs font-medium capitalize text-neutral-700 dark:border-neutral-700 dark:text-neutral-300">
              {activeTenant.role}
            </span>
          ) : null}
        </div>
        <form
          onSubmit={handleCreateTenant}
          className="grid gap-3 sm:grid-cols-3"
        >
          <input
            aria-label="Organization slug"
            placeholder="acme-prod"
            required
            value={tenantSlug}
            onChange={(event) => setTenantSlug(event.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          />
          <input
            aria-label="Organization name"
            placeholder="Acme Production"
            required
            value={tenantName}
            onChange={(event) => setTenantName(event.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          />
          <button
            type="submit"
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Create organization
          </button>
        </form>
      </section>

      {selectedTenant ? (
        <>
          <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-lg font-medium">
              Team &amp; Members ({members.length})
            </h2>

            {canManageInvites ? (
              <form
                onSubmit={handleInviteMember}
                className="grid gap-3 sm:grid-cols-3"
              >
                <input
                  type="email"
                  aria-label="Invite email"
                  placeholder="teammate@example.com"
                  required
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <select
                  aria-label="Invite role"
                  value={inviteRole}
                  onChange={(event) =>
                    setInviteRole(
                      event.target.value === "admin" ? "admin" : "member",
                    )
                  }
                  className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <option value="member">Member (read &amp; export)</option>
                  {isOwner ? (
                    <option value="admin">
                      Admin (manage contracts &amp; invites)
                    </option>
                  ) : null}
                </select>
                <button
                  type="submit"
                  className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  Create invite link
                </button>
              </form>
            ) : null}

            {lastInviteUrl ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-xs dark:border-emerald-900 dark:bg-emerald-950">
                <code className="break-all text-emerald-900 dark:text-emerald-200">
                  {lastInviteUrl}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(lastInviteUrl);
                    setStatus("Invite link copied to clipboard.");
                  }}
                  className="rounded border border-emerald-400 px-2.5 py-1 font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:text-emerald-200 dark:hover:bg-emerald-900"
                >
                  Copy link
                </button>
              </div>
            ) : null}

            <ul className="divide-y divide-neutral-200 rounded-md border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {members.map((member) => {
                const isSelf = member.userId === userId;
                const canRemove =
                  isSelf ||
                  isOwner ||
                  (activeTenant?.role === "admin" && member.role === "member");
                return (
                  <li
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm"
                  >
                    <div>
                      <span className="font-medium">
                        {member.email ?? member.userId.slice(0, 8)}
                      </span>
                      {isSelf ? (
                        <span className="ml-2 text-xs text-neutral-500">
                          (you)
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {isOwner ? (
                        <select
                          aria-label={`Role for ${member.email ?? member.userId}`}
                          value={member.role}
                          onChange={(event) =>
                            void handleChangeMemberRole(
                              member.id,
                              event.target.value as
                                "owner" | "admin" | "member",
                            )
                          }
                          className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-950"
                        >
                          <option value="owner">owner</option>
                          <option value="admin">admin</option>
                          <option value="member">member</option>
                        </select>
                      ) : (
                        <span className="rounded-full border border-neutral-300 px-2 py-0.5 text-xs capitalize dark:border-neutral-700">
                          {member.role}
                        </span>
                      )}
                      {canRemove ? (
                        <button
                          type="button"
                          onClick={() => void handleRemoveMember(member)}
                          className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                        >
                          {isSelf ? "Leave" : "Remove"}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>

            {canManageInvites && invites.length > 0 ? (
              <div className="space-y-2 pt-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                  Pending invites ({invites.length})
                </h3>
                <ul className="divide-y divide-neutral-200 rounded-md border border-neutral-200 text-xs dark:divide-neutral-800 dark:border-neutral-800">
                  {invites.map((invite) => (
                    <li
                      key={invite.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
                    >
                      <div>
                        <span className="font-medium">{invite.email}</span>{" "}
                        <span className="text-neutral-500">
                          ({invite.role})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRevokeInvite(invite.id)}
                        className="rounded border border-neutral-300 px-2 py-0.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                      >
                        Revoke
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
          <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-lg font-medium">API Contracts</h2>
            <form onSubmit={handleCreateContract} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  aria-label="Contract name"
                  placeholder="petstore"
                  required
                  value={contractName}
                  onChange={(event) => setContractName(event.target.value)}
                  className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <input
                  aria-label="Upstream base URL"
                  placeholder="https://api.example.com"
                  required
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <input
                  aria-label="Allowed hosts"
                  placeholder="api.example.com"
                  required
                  value={allowedHosts}
                  onChange={(event) => setAllowedHosts(event.target.value)}
                  className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
              </div>
              <textarea
                aria-label="OpenAPI JSON or YAML"
                placeholder="Paste OpenAPI 3.0 / 3.1 JSON or YAML"
                rows={5}
                required
                value={specContent}
                onChange={(event) => setSpecContent(event.target.value)}
                className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-950"
              />
              <button
                type="submit"
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                Compile and save contract
              </button>
            </form>

            {contracts.length > 0 ? (
              <div className="space-y-3 pt-2">
                {contracts.map((contract) => (
                  <div
                    key={contract.name}
                    className="rounded-md border border-neutral-200 p-3 dark:border-neutral-800"
                  >
                    <div className="text-sm font-medium">
                      {contract.name}{" "}
                      <span className="font-normal text-neutral-500">
                        ({contract.latestRevision?.toolCount ?? 0} tools)
                      </span>
                    </div>
                    <ul className="mt-2 space-y-1 text-xs">
                      {(contract.latestRevision?.toolsSummary ?? []).map(
                        (tool) => {
                          const key = `${contract.name}::${tool.name}`;
                          return (
                            <li key={key}>
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  className="accent-primary"
                                  checked={selectedTools.has(key)}
                                  onChange={() =>
                                    toggleTool(contract.name, tool.name)
                                  }
                                />
                                <span className="font-mono">{tool.name}</span>
                                <span className="text-neutral-500">
                                  {tool.method} {tool.path}
                                </span>
                              </label>
                            </li>
                          );
                        },
                      )}
                    </ul>
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-lg font-medium">
              Bundles ({selectedTools.size} selected)
            </h2>
            <form
              onSubmit={handleCreateBundle}
              className="grid gap-3 sm:grid-cols-4"
            >
              <input
                aria-label="Bundle slug"
                placeholder="starter-bundle"
                required
                value={bundleSlug}
                onChange={(event) => setBundleSlug(event.target.value)}
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
              <input
                aria-label="Bundle name"
                placeholder="Starter Bundle"
                required
                value={bundleName}
                onChange={(event) => setBundleName(event.target.value)}
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
              <select
                aria-label="Transport"
                value={bundleTransport}
                onChange={(event) =>
                  setBundleTransport(
                    event.target.value === "stdio" ? "stdio" : "http",
                  )
                }
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              >
                <option value="http">HTTP (self-hosted)</option>
                <option value="stdio">stdio (local)</option>
              </select>
              <button
                type="submit"
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                Save bundle
              </button>
            </form>

            {bundles.length > 0 ? (
              <ul className="space-y-2 pt-2">
                {bundles.map((bundle) => (
                  <li
                    key={bundle.slug}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800"
                  >
                    <div>
                      <span className="font-medium">{bundle.name}</span>{" "}
                      <span className="font-mono text-xs text-neutral-500">
                        {bundle.slug} ({bundle.latestRevision?.toolCount ?? 0}{" "}
                        tools)
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (!accessToken) return;
                          void downloadBundleZip(
                            accessToken,
                            selectedTenant,
                            bundle.slug,
                            "http",
                          ).catch((err) =>
                            setError(
                              err instanceof Error ? err.message : String(err),
                            ),
                          );
                        }}
                        className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
                      >
                        Download HTTP zip
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!accessToken) return;
                          void downloadBundleZip(
                            accessToken,
                            selectedTenant,
                            bundle.slug,
                            "stdio",
                          ).catch((err) =>
                            setError(
                              err instanceof Error ? err.message : String(err),
                            ),
                          );
                        }}
                        className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
                      >
                        Download stdio zip
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </>
      ) : null}

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-white p-5 text-sm dark:border-neutral-800 dark:bg-neutral-900">
        <div>
          <h2 className="font-medium">Privacy &amp; Settings</h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Review data handling or update your opt-in analytics choice.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Link href="/privacy" className="text-primary underline">
            Privacy &amp; Cookies
          </Link>
          <CookiePreferencesButton className="rounded-md border border-neutral-300 px-3 py-1.5 font-medium hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent" />
        </div>
      </section>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { CookiePreferencesButton } from "@/components/cookie-consent-banner";
import {
  createBundle,
  createContract,
  createTenant,
  createTenantInvite,
  deleteBundle,
  deleteContract,
  deleteContractRevision,
  downloadBundleZip,
  formatApiError,
  getBundle,
  getContract,
  listBundles,
  listContracts,
  listTenantMembers,
  listTenants,
  removeTenantMember,
  revokeTenantInvite,
  updateBundle,
  updateContract,
  updateTenantMemberRole,
  type BundleSummary,
  type ContractRevisionSummary,
  type ContractSummary,
  type TenantInviteSummary,
  type TenantMemberSummary,
  type TenantSummary,
} from "@/lib/api";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

function FieldLabel({
  htmlFor,
  label,
  tooltip,
}: {
  htmlFor: string;
  label: string;
  tooltip: string;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200"
    >
      <span>{label}</span>
      <span
        title={tooltip}
        aria-label={tooltip}
        className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-neutral-300 text-[10px] font-semibold text-neutral-500 hover:border-primary/60 hover:text-primary dark:border-neutral-700 dark:text-neutral-400"
      >
        i
      </span>
    </label>
  );
}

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

  const [selectedContractFilter, setSelectedContractFilter] =
    useState<string>("all");
  const [toolSearch, setToolSearch] = useState("");

  const [editingContractName, setEditingContractName] = useState<string | null>(
    null,
  );
  const [editContractName, setEditContractName] = useState("");
  const [editContractBaseUrl, setEditContractBaseUrl] = useState("");
  const [editContractAllowedHosts, setEditContractAllowedHosts] = useState("");
  const [editContractAllowInsecureHttp, setEditContractAllowInsecureHttp] =
    useState(false);
  const [confirmDeleteContract, setConfirmDeleteContract] = useState<
    string | null
  >(null);
  const [openRevisionsContract, setOpenRevisionsContract] = useState<
    string | null
  >(null);
  const [contractRevisions, setContractRevisions] = useState<
    Record<string, ContractRevisionSummary[]>
  >({});

  const [bundleSlug, setBundleSlug] = useState("");
  const [bundleName, setBundleName] = useState("");
  const [bundleMaxTools, setBundleMaxTools] = useState(40);
  const [bundleTransport, setBundleTransport] = useState<"http" | "stdio">(
    "http",
  );
  const [editingBundleSlug, setEditingBundleSlug] = useState<string | null>(
    null,
  );
  const [confirmDeleteBundle, setConfirmDeleteBundle] = useState<string | null>(
    null,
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
          setError(formatApiError(err));
        }
      });
  }, [router]);

  useEffect(() => {
    if (!accessToken || !selectedTenant) return;
    setSelectedTools(new Set());
    setLastInviteUrl(null);
    setSelectedContractFilter("all");
    setToolSearch("");
    setEditingContractName(null);
    setConfirmDeleteContract(null);
    setOpenRevisionsContract(null);
    setContractRevisions({});
    setEditingBundleSlug(null);
    setConfirmDeleteBundle(null);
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
      .catch((err) => setError(formatApiError(err)));
  }, [accessToken, selectedTenant]);

  const visibleContracts = useMemo(() => {
    if (selectedContractFilter === "all") return contracts;
    return contracts.filter((c) => c.name === selectedContractFilter);
  }, [contracts, selectedContractFilter]);

  const normalizedSearch = toolSearch.trim().toLowerCase();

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
      setError(formatApiError(err));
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
      setError(formatApiError(err));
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
      setError(formatApiError(err));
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
      setError(formatApiError(err));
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
      setError(formatApiError(err));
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
      setSelectedContractFilter(contract.name);
      setContractName("");
      setBaseUrl("");
      setAllowedHosts("");
      setSpecContent("");
      setStatus(
        `Compiled and saved '${contract.name}' (${contract.latestRevision?.toolCount ?? 0} tools).`,
      );
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  function startEditContract(contract: ContractSummary) {
    setEditingContractName(contract.name);
    setEditContractName(contract.name);
    setEditContractBaseUrl(contract.baseUrl);
    setEditContractAllowedHosts(contract.allowedHosts.join(", "));
    setEditContractAllowInsecureHttp(contract.allowInsecureHttp);
    setConfirmDeleteContract(null);
  }

  async function handleSaveContractEdit(
    event: FormEvent<HTMLFormElement>,
    originalName: string,
  ) {
    event.preventDefault();
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      const hosts = editContractAllowedHosts
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean);
      const saved = await updateContract(
        accessToken,
        selectedTenant,
        originalName,
        {
          name: editContractName.trim(),
          baseUrl: editContractBaseUrl.trim(),
          allowedHosts: hosts,
          allowInsecureHttp: editContractAllowInsecureHttp,
        },
      );
      const updated = await listContracts(accessToken, selectedTenant);
      setContracts(updated);
      if (selectedContractFilter === originalName) {
        setSelectedContractFilter(saved.name);
      }
      if (originalName !== saved.name) {
        setSelectedTools((prev) => {
          const next = new Set<string>();
          for (const key of prev) {
            const sep = key.indexOf("::");
            const cName = key.slice(0, sep);
            const toolName = key.slice(sep + 2);
            next.add(
              cName === originalName ? `${saved.name}::${toolName}` : key,
            );
          }
          return next;
        });
      }
      setEditingContractName(null);
      setStatus(`Updated contract '${saved.name}'.`);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  async function handleDeleteContract(name: string) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await deleteContract(accessToken, selectedTenant, name);
      const updated = await listContracts(accessToken, selectedTenant);
      setContracts(updated);
      if (selectedContractFilter === name) {
        setSelectedContractFilter("all");
      }
      setSelectedTools((prev) => {
        const next = new Set<string>();
        for (const key of prev) {
          if (!key.startsWith(`${name}::`)) next.add(key);
        }
        return next;
      });
      setConfirmDeleteContract(null);
      setStatus(`Deleted contract '${name}'.`);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  async function handleToggleRevisions(name: string) {
    if (!accessToken || !selectedTenant) return;
    if (openRevisionsContract === name) {
      setOpenRevisionsContract(null);
      return;
    }
    setError(null);
    try {
      const detail = await getContract(accessToken, selectedTenant, name);
      setContractRevisions((prev) => ({ ...prev, [name]: detail.revisions }));
      setOpenRevisionsContract(name);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  async function handleDeleteRevision(
    contractNameValue: string,
    revisionHash: string,
  ) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await deleteContractRevision(
        accessToken,
        selectedTenant,
        contractNameValue,
        revisionHash,
      );
      const [detail, updatedContracts] = await Promise.all([
        getContract(accessToken, selectedTenant, contractNameValue),
        listContracts(accessToken, selectedTenant),
      ]);
      setContractRevisions((prev) => ({
        ...prev,
        [contractNameValue]: detail.revisions,
      }));
      setContracts(updatedContracts);
      setStatus(`Deleted revision ${revisionHash.slice(0, 12)}.`);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  async function handleSubmitBundle(event: FormEvent<HTMLFormElement>) {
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
    if (editingBundleSlug) {
      try {
        const result = await updateBundle(
          accessToken,
          selectedTenant,
          editingBundleSlug,
          {
            slug: bundleSlug.trim(),
            name: bundleName.trim(),
            maxTools: bundleMaxTools,
            transport: bundleTransport,
            ...(tools.length > 0 ? { tools } : {}),
          },
        );
        const updated = await listBundles(accessToken, selectedTenant);
        setBundles(updated);
        resetBundleForm();
        setStatus(`Updated bundle '${result.bundle.slug}'.`);
      } catch (err) {
        setError(formatApiError(err));
      }
      return;
    }

    if (tools.length === 0) {
      setError("Select at least one compiled tool for the bundle.");
      return;
    }
    try {
      const result = await createBundle(accessToken, selectedTenant, {
        slug: bundleSlug.trim(),
        name: bundleName.trim(),
        maxTools: bundleMaxTools,
        transport: bundleTransport,
        tools,
      });
      const updated = await listBundles(accessToken, selectedTenant);
      setBundles(updated);
      resetBundleForm();
      setStatus(`Saved bundle '${result.bundle.slug}'.`);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  function resetBundleForm() {
    setEditingBundleSlug(null);
    setBundleSlug("");
    setBundleName("");
    setBundleMaxTools(40);
    setBundleTransport("http");
    setSelectedTools(new Set());
  }

  async function startEditBundle(bundle: BundleSummary) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setEditingBundleSlug(bundle.slug);
    setBundleSlug(bundle.slug);
    setBundleName(bundle.name);
    setBundleMaxTools(bundle.maxTools);
    setBundleTransport(bundle.transport);
    setConfirmDeleteBundle(null);
    try {
      const detail = await getBundle(accessToken, selectedTenant, bundle.slug);
      const latestTools = detail.revisions[0]?.definition?.tools ?? [];
      setSelectedTools(
        new Set(latestTools.map((t) => `${t.contract}::${t.tool}`)),
      );
      setStatus(
        `Editing bundle '${bundle.slug}'. Adjust fields or selected tools, then save.`,
      );
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  async function handleDeleteBundle(slug: string) {
    if (!accessToken || !selectedTenant) return;
    setError(null);
    setStatus(null);
    try {
      await deleteBundle(accessToken, selectedTenant, slug);
      const updated = await listBundles(accessToken, selectedTenant);
      setBundles(updated);
      if (editingBundleSlug === slug) {
        resetBundleForm();
      }
      setConfirmDeleteBundle(null);
      setStatus(`Deleted bundle '${slug}'.`);
    } catch (err) {
      setError(formatApiError(err));
    }
  }

  function toggleTool(contractNameValue: string, toolName: string) {
    const key = `${contractNameValue}::${toolName}`;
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
        <div>
          <h2 className="text-lg font-medium">Organizations</h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Organizations isolate your team members, saved API contracts, and
            curated MCP bundles.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <FieldLabel
            htmlFor="tenant-select"
            label="Active organization"
            tooltip="All contracts, bundles, and members shown below belong to the selected organization."
          />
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
          className="grid gap-3 pt-1 sm:grid-cols-3 sm:items-end"
        >
          <div className="space-y-1">
            <FieldLabel
              htmlFor="tenant-slug"
              label="Organization slug"
              tooltip="Lowercase letters, numbers, and hyphens only. Used in API URLs and exported configs."
            />
            <input
              id="tenant-slug"
              aria-label="Organization slug"
              placeholder="acme-prod"
              required
              value={tenantSlug}
              onChange={(event) => setTenantSlug(event.target.value)}
              className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
            <p className="text-[11px] text-neutral-500">
              Unique URL-safe ID (e.g. <code>acme-prod</code>).
            </p>
          </div>
          <div className="space-y-1">
            <FieldLabel
              htmlFor="tenant-name"
              label="Organization name"
              tooltip="Human-friendly display name shown to members in the workspace switcher."
            />
            <input
              id="tenant-name"
              aria-label="Organization name"
              placeholder="Acme Production"
              required
              value={tenantName}
              onChange={(event) => setTenantName(event.target.value)}
              className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
            <p className="text-[11px] text-neutral-500">
              Display name for your team or environment.
            </p>
          </div>
          <div className="sm:pb-5">
            <button
              type="submit"
              className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              Create organization
            </button>
          </div>
        </form>
      </section>

      {selectedTenant ? (
        <>
          <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <div>
              <h2 className="text-lg font-medium">
                Team &amp; Members ({members.length})
              </h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                Invite teammates to share compiled API contracts and create or
                download MCP bundles together.
              </p>
            </div>

            {canManageInvites ? (
              <form
                onSubmit={handleInviteMember}
                className="grid gap-3 sm:grid-cols-3 sm:items-end"
              >
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor="invite-email"
                    label="Teammate email"
                    tooltip="The invite link can only be accepted by a user signed in with this exact email address."
                  />
                  <input
                    id="invite-email"
                    type="email"
                    aria-label="Invite email"
                    placeholder="teammate@example.com"
                    required
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                    className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  />
                  <p className="text-[11px] text-neutral-500">
                    Must match the email they sign in with.
                  </p>
                </div>
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor="invite-role"
                    label="Role"
                    tooltip="Members can view and export bundles. Admins can also manage contracts and invite members."
                  />
                  <select
                    id="invite-role"
                    aria-label="Invite role"
                    value={inviteRole}
                    onChange={(event) =>
                      setInviteRole(
                        event.target.value === "admin" ? "admin" : "member",
                      )
                    }
                    className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    <option value="member">Member (read &amp; export)</option>
                    {isOwner ? (
                      <option value="admin">
                        Admin (manage contracts &amp; invites)
                      </option>
                    ) : null}
                  </select>
                  <p className="text-[11px] text-neutral-500">
                    Controls permissions inside this organization.
                  </p>
                </div>
                <div className="sm:pb-5">
                  <button
                    type="submit"
                    className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    Create invite link
                  </button>
                </div>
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
            <div>
              <h2 className="text-lg font-medium">API Contracts</h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                Compile an OpenAPI 3.0/3.1 spec into MCP tool definitions.
                Re-submitting with the same contract name saves a new version.
              </p>
            </div>
            <form onSubmit={handleCreateContract} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor="contract-name"
                    label="Contract name"
                    tooltip="1-64 letters, numbers, hyphens, or underscores. Reusing a name adds a new revision."
                  />
                  <input
                    id="contract-name"
                    aria-label="Contract name"
                    placeholder="petstore"
                    required
                    value={contractName}
                    onChange={(event) => setContractName(event.target.value)}
                    className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  />
                  <p className="text-[11px] text-neutral-500">
                    Short identifier for this API (e.g. <code>petstore</code>).
                  </p>
                </div>
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor="contract-base-url"
                    label="Upstream base URL"
                    tooltip="The HTTPS origin (and optional path prefix) that generated MCP tools will call at runtime."
                  />
                  <input
                    id="contract-base-url"
                    aria-label="Upstream base URL"
                    placeholder="https://api.example.com"
                    required
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  />
                  <p className="text-[11px] text-neutral-500">
                    Target API URL without query strings.
                  </p>
                </div>
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor="contract-allowed-hosts"
                    label="Allowed hosts (domains)"
                    tooltip="SSRF allowlist: the exported MCP server will only connect to these hostnames. Must include the base URL host."
                  />
                  <input
                    id="contract-allowed-hosts"
                    aria-label="Allowed hosts"
                    placeholder="api.example.com"
                    required
                    value={allowedHosts}
                    onChange={(event) => setAllowedHosts(event.target.value)}
                    className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  />
                  <p className="text-[11px] text-neutral-500">
                    Comma-separated hostnames for outbound security.
                  </p>
                </div>
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor="contract-spec"
                  label="OpenAPI specification (JSON or YAML)"
                  tooltip="Paste your OpenAPI 3.0 or 3.1 schema. Each supported endpoint is compiled into a selectable tool."
                />
                <textarea
                  id="contract-spec"
                  aria-label="OpenAPI JSON or YAML"
                  placeholder="Paste OpenAPI 3.0 / 3.1 JSON or YAML"
                  rows={5}
                  required
                  value={specContent}
                  onChange={(event) => setSpecContent(event.target.value)}
                  className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 font-mono text-xs dark:border-neutral-700 dark:bg-neutral-950"
                />
                <p className="text-[11px] text-neutral-500">
                  Compiled strictly on save; diagnostics are returned if
                  validation fails.
                </p>
              </div>
              <button
                type="submit"
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                Compile and save contract
              </button>
            </form>

            {contracts.length > 0 ? (
              <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <FieldLabel
                      htmlFor="contract-filter-select"
                      label="Show contract tools"
                      tooltip="Pick a single contract to avoid scrolling through multiple large specs at once."
                    />
                    <select
                      id="contract-filter-select"
                      value={selectedContractFilter}
                      onChange={(event) =>
                        setSelectedContractFilter(event.target.value)
                      }
                      className="w-full rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                    >
                      <option value="all">
                        All contracts ({contracts.length})
                      </option>
                      {contracts.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name} ({c.latestRevision?.toolCount ?? 0} tools)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <FieldLabel
                      htmlFor="tool-search"
                      label="Filter tools"
                      tooltip="Instant client-side filter by tool name, HTTP method, path, or description."
                    />
                    <input
                      id="tool-search"
                      type="search"
                      placeholder="Search by name, method, path, or description..."
                      value={toolSearch}
                      onChange={(event) => setToolSearch(event.target.value)}
                      className="w-full rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                    />
                  </div>
                </div>

                {visibleContracts.map((contract) => {
                  const allTools = contract.latestRevision?.toolsSummary ?? [];
                  const filteredTools = normalizedSearch
                    ? allTools.filter((tool) => {
                        const haystack =
                          `${tool.name} ${tool.method} ${tool.path} ${tool.description}`.toLowerCase();
                        return haystack.includes(normalizedSearch);
                      })
                    : allTools;
                  const isEditing = editingContractName === contract.name;
                  const isRevisionsOpen =
                    openRevisionsContract === contract.name;
                  const revisionsList = contractRevisions[contract.name] ?? [];

                  return (
                    <div
                      key={contract.name}
                      className="space-y-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-medium">
                            {contract.name}{" "}
                            <span className="font-normal text-neutral-500">
                              (
                              {normalizedSearch
                                ? `showing ${filteredTools.length} of ${allTools.length}`
                                : `${allTools.length}`}{" "}
                              tools)
                            </span>
                          </div>
                          <div className="text-xs text-neutral-500">
                            {contract.baseUrl} &middot; hosts:{" "}
                            {contract.allowedHosts.join(", ")}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleRevisions(contract.name)
                            }
                            className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                          >
                            {isRevisionsOpen ? "Hide revisions" : "Revisions"}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEditContract(contract)}
                            className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                          >
                            Edit
                          </button>
                          {confirmDeleteContract === contract.name ? (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleDeleteContract(contract.name)
                                }
                                className="rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
                              >
                                Confirm delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteContract(null)}
                                className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteContract(contract.name);
                                setEditingContractName(null);
                              }}
                              className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>

                      {isEditing ? (
                        <form
                          onSubmit={(event) =>
                            void handleSaveContractEdit(event, contract.name)
                          }
                          className="space-y-3 rounded-md border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950"
                        >
                          <div className="grid gap-3 sm:grid-cols-3">
                            <div className="space-y-1">
                              <FieldLabel
                                htmlFor={`edit-name-${contract.name}`}
                                label="Contract name"
                                tooltip="Renaming is allowed when no bundle references this contract."
                              />
                              <input
                                id={`edit-name-${contract.name}`}
                                required
                                value={editContractName}
                                onChange={(event) =>
                                  setEditContractName(event.target.value)
                                }
                                className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              />
                            </div>
                            <div className="space-y-1">
                              <FieldLabel
                                htmlFor={`edit-url-${contract.name}`}
                                label="Upstream base URL"
                                tooltip="Update the upstream base URL used by exported bundles."
                              />
                              <input
                                id={`edit-url-${contract.name}`}
                                required
                                value={editContractBaseUrl}
                                onChange={(event) =>
                                  setEditContractBaseUrl(event.target.value)
                                }
                                className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              />
                            </div>
                            <div className="space-y-1">
                              <FieldLabel
                                htmlFor={`edit-hosts-${contract.name}`}
                                label="Allowed hosts"
                                tooltip="Comma-separated hostnames allowed for outbound calls."
                              />
                              <input
                                id={`edit-hosts-${contract.name}`}
                                required
                                value={editContractAllowedHosts}
                                onChange={(event) =>
                                  setEditContractAllowedHosts(
                                    event.target.value,
                                  )
                                }
                                className="w-full rounded border border-neutral-300 bg-white px-2.5 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                              />
                            </div>
                          </div>
                          <label className="flex items-center gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                            <input
                              type="checkbox"
                              checked={editContractAllowInsecureHttp}
                              onChange={(event) =>
                                setEditContractAllowInsecureHttp(
                                  event.target.checked,
                                )
                              }
                            />
                            Allow insecure HTTP base URL (for local/dev testing
                            only)
                          </label>
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              className="rounded bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                            >
                              Save changes
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingContractName(null)}
                              className="rounded border border-neutral-300 px-3 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : null}

                      {isRevisionsOpen ? (
                        <div className="space-y-2 rounded-md border border-neutral-200 bg-neutral-50 p-3 text-xs dark:border-neutral-800 dark:bg-neutral-950">
                          <div className="font-medium">
                            Saved revisions ({revisionsList.length})
                          </div>
                          {revisionsList.length === 0 ? (
                            <p className="text-neutral-500">
                              No revisions found.
                            </p>
                          ) : (
                            <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
                              {revisionsList.map((rev, idx) => (
                                <li
                                  key={rev.revisionHash}
                                  className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                                >
                                  <div>
                                    <span className="font-mono">
                                      {rev.revisionHash.slice(0, 12)}
                                    </span>{" "}
                                    {idx === 0 ? (
                                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                                        latest
                                      </span>
                                    ) : null}{" "}
                                    <span className="text-neutral-500">
                                      &middot; {rev.toolCount} tools &middot;{" "}
                                      {new Date(rev.createdAt).toLocaleString()}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDeleteRevision(
                                        contract.name,
                                        rev.revisionHash,
                                      )
                                    }
                                    className="rounded border border-red-300 px-2 py-0.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                                  >
                                    Delete revision
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ) : null}

                      <div className="max-h-96 overflow-y-auto pr-1">
                        {filteredTools.length === 0 ? (
                          <p className="py-2 text-xs text-neutral-500">
                            No tools match &ldquo;{toolSearch}&rdquo;.
                          </p>
                        ) : (
                          <ul className="space-y-1 text-xs">
                            {filteredTools.map((tool) => {
                              const key = `${contract.name}::${tool.name}`;
                              return (
                                <li key={key}>
                                  <label className="flex items-start gap-2 rounded px-1 py-0.5 hover:bg-neutral-50 dark:hover:bg-neutral-800/50">
                                    <input
                                      type="checkbox"
                                      className="mt-0.5 accent-primary"
                                      checked={selectedTools.has(key)}
                                      onChange={() =>
                                        toggleTool(contract.name, tool.name)
                                      }
                                    />
                                    <span>
                                      <span className="font-mono font-medium">
                                        {tool.name}
                                      </span>{" "}
                                      <span className="text-neutral-500">
                                        {tool.method} {tool.path}
                                      </span>
                                      {tool.description ? (
                                        <span className="block text-[11px] text-neutral-500">
                                          {tool.description}
                                        </span>
                                      ) : null}
                                    </span>
                                  </label>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>

          <section className="space-y-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900">
            <div>
              <h2 className="text-lg font-medium">
                Bundles ({selectedTools.size} tools selected)
              </h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-400">
                Package selected tools into a downloadable self-hosted MCP
                server. Check tools above to include them in a new or edited
                bundle.
              </p>
            </div>
            <form
              onSubmit={handleSubmitBundle}
              className="grid gap-3 sm:grid-cols-5 sm:items-end"
            >
              <div className="space-y-1">
                <FieldLabel
                  htmlFor="bundle-slug"
                  label="Bundle slug"
                  tooltip="Lowercase letters, numbers, and hyphens only. Used as the bundle identifier and download filename."
                />
                <input
                  id="bundle-slug"
                  aria-label="Bundle slug"
                  placeholder="starter-bundle"
                  required
                  value={bundleSlug}
                  onChange={(event) => setBundleSlug(event.target.value)}
                  className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <p className="text-[11px] text-neutral-500">
                  URL-safe ID for the bundle.
                </p>
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor="bundle-name"
                  label="Bundle name"
                  tooltip="Human-readable label displayed in the bundles list."
                />
                <input
                  id="bundle-name"
                  aria-label="Bundle name"
                  placeholder="Starter Bundle"
                  required
                  value={bundleName}
                  onChange={(event) => setBundleName(event.target.value)}
                  className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <p className="text-[11px] text-neutral-500">
                  Friendly display name.
                </p>
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor="bundle-max-tools"
                  label="Max tools"
                  tooltip="Safety cap (1-200) preventing oversized MCP toolsets from inflating agent token usage."
                />
                <input
                  id="bundle-max-tools"
                  type="number"
                  min={1}
                  max={200}
                  aria-label="Max tools"
                  required
                  value={bundleMaxTools}
                  onChange={(event) =>
                    setBundleMaxTools(
                      Math.max(
                        1,
                        Math.min(200, Number(event.target.value) || 40),
                      ),
                    )
                  }
                  className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
                <p className="text-[11px] text-neutral-500">
                  Limit between 1 and 200.
                </p>
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor="bundle-transport"
                  label="Default transport"
                  tooltip="HTTP runs as a remote/self-hosted web server; stdio runs as a local subprocess for desktop MCP clients."
                />
                <select
                  id="bundle-transport"
                  aria-label="Transport"
                  value={bundleTransport}
                  onChange={(event) =>
                    setBundleTransport(
                      event.target.value === "stdio" ? "stdio" : "http",
                    )
                  }
                  className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <option value="http">HTTP (self-hosted)</option>
                  <option value="stdio">stdio (local)</option>
                </select>
                <p className="text-[11px] text-neutral-500">
                  How clients connect.
                </p>
              </div>
              <div className="flex gap-2 sm:pb-5">
                <button
                  type="submit"
                  className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  {editingBundleSlug ? "Update bundle" : "Save bundle"}
                </button>
                {editingBundleSlug ? (
                  <button
                    type="button"
                    onClick={resetBundleForm}
                    className="rounded-md border border-neutral-300 px-3 py-2 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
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
                        tools &middot; max {bundle.maxTools} &middot;{" "}
                        {bundle.transport})
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void startEditBundle(bundle)}
                        className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!accessToken) return;
                          void downloadBundleZip(
                            accessToken,
                            selectedTenant,
                            bundle.slug,
                            "http",
                          ).catch((err) => setError(formatApiError(err)));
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
                          ).catch((err) => setError(formatApiError(err)));
                        }}
                        className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:border-primary/40 hover:bg-accent dark:border-neutral-700 dark:hover:border-primary/40 dark:hover:bg-accent"
                      >
                        Download stdio zip
                      </button>
                      {confirmDeleteBundle === bundle.slug ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleDeleteBundle(bundle.slug)}
                            className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700"
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBundle(null)}
                            className="rounded border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteBundle(bundle.slug)}
                          className="rounded border border-red-300 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
                        >
                          Delete
                        </button>
                      )}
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

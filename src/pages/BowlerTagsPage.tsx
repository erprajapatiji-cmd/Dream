import { useState, useEffect, useCallback, useMemo } from "react";
import {
  ArrowLeft, Loader2, Plus, Save, Trash2, Search, AlertCircle,
  Check, Tag, X, Pencil, Zap, RotateCw,
} from "lucide-react";
import { listBowlerAttributes, saveBowlerAttribute, deleteBowlerAttribute, fetchUntaggedBowlers, fetchBowlerBallCounts } from "@/lib/bowlerTags";
import type { BowlerAttribute } from "@/lib/types";

type BowlTypeFilter = "all" | "pace" | "spin";
type BowlArmFilter = "all" | "left" | "right";

const TYPE_OPTIONS = ["pace", "spin"] as const;
const ARM_OPTIONS = ["left", "right"] as const;

function TagChip({ value, kind }: { value: string; kind: "type" | "arm" }) {
  const styles: Record<string, string> = {
    "pace": "bg-orange-500/15 text-orange-300 border-orange-500/30",
    "spin": "bg-sky-500/15 text-sky-300 border-sky-500/30",
    "left": "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    "right": "bg-amber-500/15 text-amber-300 border-amber-500/30",
  };
  return (
    <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${styles[value] ?? "border-slate-700 bg-slate-800 text-slate-400"}`}>
      {kind === "arm" ? `${value}-arm` : value}
    </span>
  );
}

export default function BowlerTagsPage({ onNavigate }: { onNavigate: (page: string, params?: Record<string, string>) => void }) {
  const [tags, setTags] = useState<BowlerAttribute[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [ballCounts, setBallCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // add form
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<"pace" | "spin">("pace");
  const [newArm, setNewArm] = useState<"left" | "right">("right");

  // inline edit
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<"pace" | "spin">("pace");
  const [editArm, setEditArm] = useState<"left" | "right">("right");

  // filters / search
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<BowlTypeFilter>("all");
  const [armFilter, setArmFilter] = useState<BowlArmFilter>("all");
  const [suggestLimit, setSuggestLimit] = useState(50);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tagRows, untagged] = await Promise.all([
        listBowlerAttributes(),
        fetchUntaggedBowlers(2000),
      ]);
      setTags(tagRows);
      setSuggestions(untagged.map((u) => u.bowler));
      const namesToCount = [
        ...tagRows.map((t) => t.name),
        ...untagged.slice(0, 50).map((u) => u.bowler),
      ];
      if (namesToCount.length > 0) {
        setBallCounts(await fetchBowlerBallCounts(namesToCount));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load bowler tags");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 2500);
  };

  const handleAdd = async () => {
    if (!newName.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await saveBowlerAttribute(newName.trim(), newType, newArm);
      flash(`Saved ${newName.trim()}`);
      const savedName = newName.trim();
      setNewName("");
      await loadData();
      setBallCounts((prev) => ({ ...prev, [savedName]: prev[savedName] ?? 0 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save bowler tag");
    }
    setSaving(false);
  };

  const startEdit = (tag: BowlerAttribute) => {
    setEditId(tag.id);
    setEditName(tag.name);
    setEditType(tag.bowl_type === "spin" ? "spin" : "pace");
    setEditArm(tag.bowl_arm === "left" ? "left" : "right");
  };

  const handleEditSave = async () => {
    if (!editId || !editName.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await saveBowlerAttribute(editName.trim(), editType, editArm);
      flash("Tag updated");
      setEditId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update bowler tag");
    }
    setSaving(false);
  };

  const handleDelete = async (id: string, name: string) => {
    try {
      await deleteBowlerAttribute(id);
      flash(`Removed ${name}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete bowler tag");
    }
  };

  const filteredTags = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tags.filter((t) => {
      if (q && !t.name.toLowerCase().includes(q)) return false;
      if (typeFilter !== "all" && t.bowl_type !== typeFilter) return false;
      if (armFilter !== "all" && t.bowl_arm !== armFilter) return false;
      return true;
    });
  }, [tags, search, typeFilter, armFilter]);

  const visibleSuggestions = useMemo(
    () => suggestions
      .filter((s) => !newName.trim() || s.toLowerCase().includes(newName.trim().toLowerCase()))
      .slice(0, suggestLimit),
    [suggestions, newName, suggestLimit]
  );

  const nameConflict =
    newName.trim() !== "" &&
    suggestions.some((s) => s.toLowerCase() === newName.trim().toLowerCase());

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6">
          <button
            onClick={() => onNavigate("settings")}
            className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors"
          >
            <ArrowLeft size={16} /> Back to Settings
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-2.5">
            <Zap size={20} className="text-blue-400" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Bowler Tags</h1>
            <p className="mt-0.5 text-sm text-slate-400">
              Tag bowlers as pace/spin and left/right arm so matchup splits work.
            </p>
          </div>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-4">
            <AlertCircle className="mt-0.5 shrink-0 text-red-400" size={20} />
            <p className="text-sm text-red-300">{error}</p>
          </div>
        )}
        {notice && (
          <div className="mt-4 flex items-center gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4">
            <Check className="shrink-0 text-emerald-400" size={18} />
            <p className="text-sm text-emerald-300">{notice}</p>
          </div>
        )}

        {/* Add form */}
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <Plus size={18} className="text-blue-400" />
            Tag a Bowler
          </h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
            <input
              type="text"
              placeholder="Bowler name (e.g. Jasprit Bumrah)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAdd()}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value as "pace" | "spin")}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{t === "pace" ? "Pace" : "Spin"}</option>)}
            </select>
            <select
              value={newArm}
              onChange={(e) => setNewArm(e.target.value as "left" | "right")}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              {ARM_OPTIONS.map((a) => <option key={a} value={a}>{a === "left" ? "Left-arm" : "Right-arm"}</option>)}
            </select>
            <button
              onClick={handleAdd}
              disabled={!newName.trim() || saving}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 transition-colors disabled:opacity-50"
            >
              {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
              Save
            </button>
          </div>
          {newName.trim() && nameConflict && (
            <p className="mt-2 text-xs text-amber-300">
              A tag with this exact name exists already in your untagged list — saving will update it.
            </p>
          )}

          {visibleSuggestions.length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-medium text-slate-400">
                Untagged bowlers in your data {newName.trim() ? `matching "${newName.trim()}"` : "(most balls first)"}:
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {visibleSuggestions.map((s) => (
                  <button
                    key={s}
                    onClick={() => setNewName(s)}
                    className="group inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/60 px-3 py-1 text-xs text-slate-300 hover:border-blue-500/50 hover:bg-blue-500/10 hover:text-blue-200 transition-colors"
                  >
                    {s}
                    {ballCounts[s] !== undefined && (
                      <span className="text-slate-500 group-hover:text-blue-300/70">{ballCounts[s]}</span>
                    )}
                  </button>
                ))}
              </div>
              {suggestions.length > suggestLimit && (
                <button
                  onClick={() => setSuggestLimit((l) => l + 100)}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 transition-colors"
                >
                  <RotateCw size={12} />
                  Show more ({suggestions.length - suggestLimit} remaining)
                </button>
              )}
            </div>
          )}
        </div>

        {/* Search + filters */}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              placeholder="Search tagged bowlers..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as BowlTypeFilter)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All types</option>
            <option value="pace">Pace</option>
            <option value="spin">Spin</option>
          </select>
          <select
            value={armFilter}
            onChange={(e) => setArmFilter(e.target.value as BowlArmFilter)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All arms</option>
            <option value="left">Left-arm</option>
            <option value="right">Right-arm</option>
          </select>
        </div>

        {/* Tagged list */}
        <div className="mt-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-400">
            Tagged Bowlers {tags.length > 0 && `(${tags.length})`}
          </h2>
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="animate-spin text-slate-500" size={24} />
            </div>
          ) : tags.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center">
              <Tag size={24} className="mx-auto mb-3 text-slate-600" />
              <p className="text-slate-400">No bowlers tagged yet.</p>
              <p className="mt-1 text-sm text-slate-500">
                Add a bowler above or pick one from the untagged list — matchup splits start working immediately.
              </p>
            </div>
          ) : filteredTags.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-slate-400">
              No tagged bowlers match your search or filters.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredTags.map((tag) => (
                <div
                  key={tag.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/60 p-4"
                >
                  {editId === tag.id ? (
                    <div className="space-y-3">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-medium text-slate-100 focus:border-blue-500 focus:outline-none"
                      />
                      <div className="flex flex-wrap gap-2">
                        <select
                          value={editType}
                          onChange={(e) => setEditType(e.target.value as "pace" | "spin")}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                        >
                          {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{t === "pace" ? "Pace" : "Spin"}</option>)}
                        </select>
                        <select
                          value={editArm}
                          onChange={(e) => setEditArm(e.target.value as "left" | "right")}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                        >
                          {ARM_OPTIONS.map((a) => <option key={a} value={a}>{a === "left" ? "Left-arm" : "Right-arm"}</option>)}
                        </select>
                        <div className="ml-auto flex gap-2">
                          <button
                            onClick={() => setEditId(null)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
                          >
                            <X size={14} /> Cancel
                          </button>
                          <button
                            onClick={handleEditSave}
                            disabled={!editName.trim() || saving}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500 transition-colors disabled:opacity-50"
                          >
                            {saving ? <Loader2 className="animate-spin" size={14} /> : <Save size={14} />} Save
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate font-medium text-slate-200">{tag.name}</p>
                          <TagChip value={tag.bowl_type} kind="type" />
                          <TagChip value={tag.bowl_arm} kind="arm" />
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {ballCounts[tag.name] !== undefined
                            ? `${ballCounts[tag.name].toLocaleString()} balls in your data`
                            : "Loading ball count..."}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          onClick={() => startEdit(tag)}
                          className="rounded-lg border border-slate-700 p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
                          title="Edit tag"
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          onClick={() => handleDelete(tag.id, tag.name)}
                          className="rounded-lg border border-slate-700 p-2 text-red-400 hover:bg-red-500/10 hover:border-red-500/30 transition-colors"
                          title="Delete tag"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* AI Video Studio — Frontend Controller (Zero external dependencies, strictly escaped DOM rendering) */
(() => {
  const TOKEN = document.body.dataset.studioToken || "";
  const state = {
    currentView: "home",
    projects: [],
    editingProject: null,
    activeProjectId: null,
    board: null,
    boardAssets: [],
    selectedShotId: null,
    planningMode: "full_ai",
    activeStoryTab: "cerita",
    latestBrief: null,
    latestProposal: null,
    proposals: [],
    briefs: [],
    editingFields: [],
    timelineClips: [],
    timelineAudio: [],
    reconciliation: null,
    previewUrls: new Set(),
    pendingRenderPlan: null,
    pendingCreativeRun: null,
    derivedFirstFrames: {},
    lastExportBlobUrl: null
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === "className") node.className = v;
      else if (k === "textContent") node.textContent = String(v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, String(v));
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function announce(msg) {
    const live = document.getElementById("live-status");
    if (live) live.textContent = msg;
    const alertBox = document.getElementById("alert-status");
    if (alertBox) alertBox.hidden = true;
  }

  function showError(msg) {
    const box = document.getElementById("alert-status");
    if (!box) return;
    clearNode(box);
    box.appendChild(el("span", { textContent: msg }));
    box.appendChild(el("button", { type: "button", className: "btn", textContent: "Tutup", onClick: () => { box.hidden = true; } }));
    box.hidden = false;
  }

  async function api(path, { method = "GET", body = undefined, headers = {} } = {}) {
    const res = await fetch(path, {
      method,
      headers: {
        "x-flow-token": TOKEN,
        "x-studio-ui": "1",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errors = data?.proposal?.validation_json ? JSON.parse(data.proposal.validation_json).errors : null;
      const msg = data?.error?.message || data?.error || errors?.map((error) => error.message).join(" · ") || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  function switchView(viewName) {
    state.currentView = viewName;
    document.querySelectorAll(".view-panel").forEach((sec) => {
      sec.hidden = sec.id !== `view-${viewName}`;
    });
    document.querySelectorAll("[data-view]").forEach((btn) => {
      if (btn.dataset.view === viewName) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    if (viewName === "board" && state.activeProjectId) loadBoard();
    if (viewName === "story" && state.activeProjectId) loadStoryState();
    if (viewName === "characters" && state.activeProjectId) loadCharactersAndAssets();
    if (viewName === "queue") loadQueue().catch((error) => showError(error.message));
    if (viewName === "timeline" && state.activeProjectId) loadTimelineView().catch((err) => showError(err.message));
    if (viewName === "credits" && state.activeProjectId) loadLedger();
    if (viewName === "settings") loadSettings();
  }

  function activateProject(projectId) {
    if (projectId === state.activeProjectId) return;
    state.activeProjectId = projectId;
    state.board = null;
    state.boardAssets = [];
    state.selectedShotId = null;
    state.latestBrief = null;
    state.latestProposal = null;
    state.briefs = [];
    state.proposals = [];
    state.derivedFirstFrames = {};
    state.timelineClips = [];
    state.timelineAudio = [];
    clearNode(document.getElementById("timeline-captions"));
  }

  async function loadStoryState() {
    const projectId = state.activeProjectId;
    if (!projectId) return;
    try {
      const [briefsRes, propsRes] = await Promise.all([
        api(`/api/v1/projects/${projectId}/story-briefs`),
        api(`/api/v1/projects/${projectId}/story-proposals`)
      ]);
      if (projectId !== state.activeProjectId) return;
      state.briefs = briefsRes.briefs || [];
      state.proposals = propsRes.proposals || [];
      state.latestBrief = state.briefs[0] || null;
      state.latestProposal = state.proposals[0] || null;
      renderProposalTabs();
    } catch (err) {
      showError(err.message);
    }
  }

  function showProposal(proposal) {
    if (proposal.project_id !== state.activeProjectId) return;
    state.proposals = [proposal, ...state.proposals.filter((item) => item.id !== proposal.id)];
    state.latestProposal = proposal;
    renderProposalTabs();
  }

  async function refreshHealthAndProjects() {
    try {
      const [health, projData, accData] = await Promise.all([
        fetch("/api/v1/health").then((r) => r.json()),
        api(`/api/v1/projects?include_archived=${document.getElementById("show-archived-projects").checked}`),
        api("/api/v1/accounts")
      ]);
      const modeBadge = document.getElementById("mode-badge");
      modeBadge.textContent = health.mode === "mock" ? "MOCK · Lokal" : health.paid_paths_enabled ? "LIVE · Siap" : "LIVE · Render belum terverifikasi";
      modeBadge.className = `badge ${health.mode === "mock" ? "badge-mock" : "badge-live"}`;

      const acc = accData.accounts?.find((item) => item.block_status?.blocked) ?? accData.accounts?.[0];
      if (acc) {
        document.getElementById("account-badge").textContent = `Akun: ${acc.alias}`;
        document.getElementById("credits-badge").textContent = `Kredit: ${acc.balance_credits ?? "--"} (${acc.state})`;
        const incBanner = document.getElementById("incident-banner");
        incBanner.hidden = !acc.block_status?.blocked;
        const actions = document.getElementById("incident-actions");
        clearNode(actions);
        for (const id of acc.block_status?.blockingRunIds || []) {
          actions.appendChild(el("button", { type: "button", className: "btn", textContent: `Tinjau insiden ${id.slice(0, 8)}`, onClick: async () => {
            try {
              const { flow_agent_run: run } = await api(`/api/v1/creative-runs/${id}`);
              openReconcileDialog({ attempts: JSON.parse(run.evidence_json), url: `/api/v1/creative-runs/${id}/reconcile`, flowAgent: true });
            } catch (err) {
              showError(err.message);
            }
          } }));
        }
      }

      state.projects = projData.projects || [];
      renderProjects();
      if (!state.projects.some((project) => project.id === state.activeProjectId && !project.archived_at)) {
        activateProject(state.projects.find((project) => !project.archived_at)?.id ?? null);
      }
      renderProjectSwitcher();
    } catch (err) {
      showError(`Gagal memuat status studio: ${err.message}`);
    }
  }

  function renderProjectSwitcher() {
    const sel = document.getElementById("project-switcher");
    clearNode(sel);
    const active = state.projects.filter((project) => !project.archived_at);
    if (active.length === 0) {
      sel.appendChild(el("option", { value: "", textContent: "Belum ada proyek" }));
      return;
    }
    for (const p of active) {
      const opt = el("option", { value: p.id, textContent: `${p.title} (${p.aspect})` });
      if (p.id === state.activeProjectId) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  function renderProjects() {
    const list = document.getElementById("project-list");
    document.getElementById("project-count").textContent = `${state.projects.length} proyek`;
    clearNode(list);
    if (state.projects.length === 0) {
      list.appendChild(el("p", { className: "muted", textContent: "Belum ada proyek. Klik 'Buat Proyek Demo Mock' untuk memulai dalam 1 langkah." }));
      return;
    }
    for (const p of state.projects) {
      list.appendChild(
        el("div", { className: "card" }, [
          el("div", { className: "card-header", style: "margin-bottom:0;" }, [
            el("div", {}, [
              el("strong", { textContent: p.title }),
              el("div", { className: "muted tabular", textContent: `${p.aspect} · target ${Math.round((p.target_ms || 0) / 1000)}d · revisi v${p.version}` })
            ]),
            el("div", { className: "row-actions" }, p.archived_at ? [
              el("button", { type: "button", className: "btn", textContent: "Pulihkan proyek", onClick: () => setProjectArchived(p, false) })
            ] : [
              el("button", { type: "button", className: "btn btn-primary", textContent: "Buka Storyboard",
                onClick: () => { activateProject(p.id); renderProjectSwitcher(); switchView("board"); } }),
              el("button", { type: "button", className: "btn", textContent: "AI Story Studio",
                onClick: () => { activateProject(p.id); renderProjectSwitcher(); switchView("story"); } }),
              el("button", { type: "button", className: "btn", textContent: "Edit proyek", onClick: () => editProject(p) }),
              el("button", { type: "button", className: "btn", textContent: "Arsipkan", onClick: () => setProjectArchived(p, true) })
            ])
          ])
        ])
      );
    }
  }

  document.getElementById("show-archived-projects").addEventListener("change", refreshHealthAndProjects);
  document.getElementById("btn-project-edit-cancel").addEventListener("click", () => document.getElementById("dialog-project-edit").close());

  async function setProjectArchived(project, archived) {
    try {
      await api(`/api/v1/projects/${project.id}/${archived ? "archive" : "restore"}`, { method: "POST" });
      await refreshHealthAndProjects();
      announce(archived ? "Proyek diarsipkan." : "Proyek dipulihkan.");
    } catch (err) {
      showError(err.message);
    }
  }

  async function editProject(project) {
    try {
      const result = await api(`/api/v1/projects/${project.id}`);
      state.editingProject = result.project;
      document.getElementById("project-edit-name").value = result.project.title;
      document.getElementById("project-edit-script").value = result.project.script;
      document.getElementById("project-edit-budget").value = result.project.budget_credits ?? "";
      document.getElementById("dialog-project-edit").showModal();
    } catch (err) {
      showError(err.message);
    }
  }

  document.getElementById("form-project-edit").addEventListener("submit", async (event) => {
    event.preventDefault();
    const project = state.editingProject;
    const budget = document.getElementById("project-edit-budget");
    try {
      await api(`/api/v1/projects/${project.id}`, {
        method: "PATCH",
        body: {
          title: document.getElementById("project-edit-name").value,
          script: document.getElementById("project-edit-script").value,
          budget_credits: budget.value === "" ? null : budget.valueAsNumber,
          expected_version: project.version
        }
      });
      document.getElementById("dialog-project-edit").close();
      await refreshHealthAndProjects();
      announce("Proyek disimpan.");
    } catch (err) {
      showError(err.message);
    }
  });

  async function createDemoMockProject() {
    try {
      announce("Membuat proyek demo mock (4 shot)...");
      const created = await api("/api/v1/projects", {
        method: "POST",
        body: { title: "Demo Lingkungan Bersih (Mock)", aspect: "16:9", target_ms: 31000, budget_credits: 100 }
      });
      activateProject(created.project.id);
      const briefRes = await api(`/api/v1/projects/${state.activeProjectId}/story-briefs`, {
        method: "POST",
        body: {
          schema_version: 1,
          title: "Lingkungan Bersih",
          prompt: "Buat iklan layanan masyarakat pendek tentang siswa yang membersihkan sampah di teras dan mengajak menjaga kebersihan.",
          aspect: "16:9",
          target_duration_ms: 31000,
          language: "id-ID"
        }
      });
      state.latestBrief = briefRes.brief;
      const runRes = await api(`/api/v1/projects/${state.activeProjectId}/creative-runs/prepare`, {
        method: "POST",
        body: { brief_id: briefRes.brief.id, provider: "mock", model: "mock-story-v1", execute_now: true }
      });
      state.latestProposal = runRes.proposal;
      await api(`/api/v1/story-proposals/${runRes.proposal.id}/apply`, {
        method: "POST",
        headers: { "idempotency-key": `demo-apply-${runRes.proposal.id}` },
        body: { expected_project_version: created.project.version, plan_hash: runRes.proposal.plan_hash, mode: "append" }
      });
      await refreshHealthAndProjects();
      switchView("board");
      announce("Proyek Demo Mock siap dengan 4 shot (0 kredit terpakai).");
    } catch (err) {
      showError(`Gagal membuat demo mock: ${err.message}`);
    }
  }

  function renderProposalTabs() {
    const box = document.getElementById("proposal-tab-content");
    const badge = document.getElementById("proposal-rev-badge");
    const btnApply = document.getElementById("btn-apply-proposal");
    const btnRefine = document.getElementById("btn-refine-section");
    clearNode(box);
    const actions = document.getElementById("proposal-actions");
    const editor = document.getElementById("form-proposal-edit");
    const diff = document.getElementById("proposal-diff");
    actions.hidden = !state.latestProposal;
    editor.hidden = true;
    document.getElementById("refine-shot-label").hidden = !state.latestProposal || !["storyboard", "prompts"].includes(state.activeStoryTab);
    diff.textContent = "";

    if (!state.latestProposal) {
      badge.textContent = "Belum ada proposal";
      btnApply.disabled = true;
      btnRefine.disabled = true;
      box.appendChild(el("p", { className: "muted", textContent: "Buat atau impor proposal untuk meninjau 5 tab cerita." }));
      return;
    }

    const plan = JSON.parse(state.latestProposal.plan_json);
    const targetShot = document.getElementById("refine-shot");
    const selectedTarget = targetShot.value;
    clearNode(targetShot);
    targetShot.appendChild(el("option", { value: "", textContent: "Semua shot di bagian ini" }));
    for (const scene of plan.scenes ?? []) {
      for (const shot of scene.shots) targetShot.appendChild(el("option", { value: shot.id, textContent: `${scene.title} · ${shot.title}` }));
    }
    targetShot.value = [...targetShot.options].some((option) => option.value === selectedTarget) ? selectedTarget : "";
    badge.textContent = `Rev #${state.latestProposal.revision} · ${state.latestProposal.origin} · ${state.latestProposal.status === "valid" ? "Proposal Siap" : "Perlu Perbaikan"}`;
    btnApply.disabled = state.latestProposal.status !== "valid";
    btnRefine.disabled = state.planningMode === "manual" || state.latestProposal.status === "invalid";

    const history = document.getElementById("proposal-history");
    clearNode(history);
    for (const proposal of state.proposals) {
      const option = el("option", { value: proposal.id, textContent: `#${proposal.revision} · ${proposal.origin} · ${proposal.status}` });
      option.selected = proposal.id === state.latestProposal.id;
      history.appendChild(option);
    }
    const parent = state.proposals.find((item) => item.id === state.latestProposal.parent_id);
    document.getElementById("btn-proposal-revert").disabled = state.latestProposal.id === state.proposals[0]?.id || state.latestProposal.status === "invalid";
    if (parent) {
      const previous = JSON.parse(parent.plan_json);
      const changed = Object.keys(plan).filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(plan[key]));
      diff.textContent = changed.length ? `Dari revisi #${parent.revision}, berubah: ${changed.join(", ")}.` : `Isi sama dengan revisi #${parent.revision}.`;
    }

    if (state.activeStoryTab === "cerita") {
      box.appendChild(el("h4", { textContent: plan.title }));
      box.appendChild(el("p", { textContent: plan.synopsis }));
      const ul = el("ul", {}, (plan.story_beats || []).map((b) => el("li", { textContent: b })));
      box.appendChild(ul);
      box.appendChild(el("p", { className: "muted", textContent: `Naskah: ${plan.script}` }));
    } else if (state.activeStoryTab === "karakter") {
      for (const c of plan.characters || []) {
        box.appendChild(
          el("div", { className: "card" }, [
            el("strong", { textContent: `${c.name} (${c.id})` }),
            el("span", { className: "badge", style: "margin-left:8px;", textContent: "Placeholder · Belum digenerate" }),
            el("p", { className: "muted", textContent: `${c.appearance} · ${c.wardrobe}` }),
            el("p", { className: "muted", textContent: `Prompt sheet: ${c.character_sheet_prompt}` })
          ])
        );
      }
    } else if (state.activeStoryTab === "set") {
      for (const e of plan.environments || []) {
        box.appendChild(
          el("div", { className: "card" }, [
            el("strong", { textContent: `${e.name} (${e.id})` }),
            el("span", { className: "badge", style: "margin-left:8px;", textContent: "Placeholder Set" }),
            el("p", { className: "muted", textContent: `${e.description} · Pencahayaan: ${e.lighting}` }),
            el("p", { className: "muted", textContent: `Prompt set: ${e.image_prompt}` })
          ])
        );
      }
    } else if (state.activeStoryTab === "storyboard") {
      for (const sc of plan.scenes || []) {
        box.appendChild(el("h4", { textContent: `Adegan ${sc.ordinal + 1}: ${sc.title}` }));
        const grid = el("div", { className: "shot-grid" });
        for (const sh of sc.shots || []) {
          grid.appendChild(
            el("div", { className: "shot-card" }, [
              el("strong", { textContent: `${sh.ordinal + 1}. ${sh.title}` }),
              el("span", { className: `badge tabular ${sh.mode_suggestion === "native_extend" ? "badge-mode-extend" : sh.mode_suggestion === "frame_chain" ? "badge-mode-chain" : ""}`, textContent: `${sh.mode_suggestion} · ${(sh.duration_ms / 1000).toFixed(1)}d` }),
              el("p", { className: "muted", textContent: sh.action })
            ])
          );
        }
        box.appendChild(grid);
      }
    } else {
      for (const w of plan.warnings || []) {
        box.appendChild(el("div", { className: "banner banner-warning", textContent: `Peringatan: ${w}` }));
      }
      box.appendChild(el("p", { className: "muted", textContent: "Estimasi kredit belum diketahui sampai kuota render disiapkan secara terpisah." }));
    }
  }

  async function loadBoard() {
    if (!state.activeProjectId) return;
    try {
      const projectId = state.activeProjectId;
      const [board, { assets }] = await Promise.all([
        api(`/api/v1/projects/${projectId}/board`),
        api(`/api/v1/projects/${projectId}/assets`)
      ]);
      if (projectId !== state.activeProjectId) return;
      state.board = board;
      state.boardAssets = assets;
      const selected = findSelectedShot() ?? board.scenes.flatMap((scene) => scene.shots)[0];
      if (selected) {
        selectShot(selected, { skipRender: true });
      } else {
        state.selectedShotId = null;
        document.getElementById("inspector-empty").hidden = false;
        document.getElementById("form-shot-inspector").hidden = true;
      }
      renderBoard();
    } catch (err) {
      showError(`Gagal memuat storyboard: ${err.message}`);
    }
  }

  function renderTakeReview(shot, take) {
    const preview = el("div", { className: "take-preview" });
    const note = el("input", { type: "text", value: take.note ?? "", "aria-label": `Catatan take ${take.take_no}` });
    const action = (label, endpoint, method, payload) => el("button", {
      type: "button", className: "btn", textContent: label, onClick: async () => {
        try {
          await api(`/api/v1/takes/${take.id}/${endpoint}`, { method, body: payload() });
          await loadBoard();
        } catch (err) {
          showError(err.message);
        }
      }
    });
    return el("details", { className: "take-review" }, [
      el("summary", { textContent: `Take #${take.take_no} · ${take.is_selected ? "Terpilih · " : ""}${take.review_state}${take.is_stale_revision ? " · revisi lama" : ""}` }),
      el("p", { className: "muted", textContent: `${take.width ?? "?"}×${take.height ?? "?"} · ${((take.duration_ms ?? 0) / 1000).toFixed(2)} dtk · ${take.output_kind}` }),
      preview,
      note,
      el("div", { className: "row-actions" }, [
        el("button", { type: "button", className: "btn", textContent: "Pratinjau", onClick: async () => {
          try {
            const response = await fetch(`/api/v1/assets/${take.asset_id}/content`, { headers: { "x-flow-token": TOKEN } });
            if (!response.ok) throw new Error("Media tidak bisa dibaca.");
            const url = URL.createObjectURL(await response.blob());
            if (preview.dataset.url) {
              URL.revokeObjectURL(preview.dataset.url);
              state.previewUrls.delete(preview.dataset.url);
            }
            preview.dataset.url = url;
            state.previewUrls.add(url);
            clearNode(preview);
            preview.appendChild(take.mime?.startsWith("image/")
              ? el("img", { src: url, alt: `Take ${take.take_no}` })
              : el("video", { src: url, controls: "", playsinline: "" }));
          } catch (err) {
            showError(err.message);
          }
        } }),
        take.is_selected
          ? action("Batalkan pilihan", "unselect", "POST", () => ({ expected_shot_version: shot.version }))
          : take.review_state !== "rejected"
            ? action(`Pilih Take #${take.take_no}`, "select", "POST", () => ({ expected_shot_version: shot.version }))
            : null,
        action("Terima", "review", "PATCH", () => ({ review_state: "accepted", note: note.value })),
        action("Tolak", "review", "PATCH", () => ({ review_state: "rejected", note: note.value }))
      ])
    ]);
  }

  function renderBoard() {
    for (const url of state.previewUrls) URL.revokeObjectURL(url);
    state.previewUrls.clear();
    const container = document.getElementById("board-scenes-container");
    clearNode(container);
    if (!state.board || (state.board.scenes || []).length === 0) {
      container.appendChild(el("div", { className: "card muted", textContent: "Belum ada adegan di storyboard. Tambah adegan atau terapkan proposal dari AI Story Studio." }));
      return;
    }

    for (const sc of state.board.scenes) {
      const grid = el("div", { className: "shot-grid" });
      for (let i = 0; i < sc.shots.length; i++) {
        const sh = sc.shots[i];
        const rev = sh.active_revision || sh.activeRevision;
        const op = rev?.operation || "t2v";
        const modeLabel = op === "native_extend" ? "Native Extend" : op === "frame_chain" ? "Frame Chaining" : op.toUpperCase();
        const modeClass = op === "native_extend" ? "badge-mode-extend" : op === "frame_chain" ? "badge-mode-chain" : "";
        const card = el("article", { className: `shot-card ${state.selectedShotId === sh.id ? "selected" : ""}` }, [
          el("div", { className: "shot-preview" }, [
            sh.selected_take_id
              ? el("span", { className: "badge badge-success", textContent: `Take terpilih (${sh.takes?.length || 0} take)` })
              : el("span", { textContent: "Belum ada media (Placeholder)" })
          ]),
          el("div", { className: "row-actions", style: "justify-content:space-between;" }, [
            el("strong", { textContent: `${sh.ordinal + 1}. ${sh.title}` }),
            el("span", { className: `badge ${modeClass}`, textContent: modeLabel })
          ]),
          el("p", { className: "muted", style: "margin:0;", textContent: (rev?.prompt || "").slice(0, 120) || "Belum ada prompt" }),
          ...(sh.takes || []).map((take) => renderTakeReview(sh, take)),
          el("div", { className: "row-actions" }, [
            el("button", { type: "button", className: "btn btn-primary", textContent: "Siapkan render", onClick: () => { selectShot(sh, { scroll: false }); openPrepareRenderDialog(sh); } }),
            el("button", { type: "button", className: "btn", textContent: "Inspeksi", onClick: () => selectShot(sh, { scroll: true }) }),
            el("button", {
              type: "button",
              className: "btn",
              textContent: "Duplikat",
              onClick: async () => {
                try {
                  await api(`/api/v1/shots/${sh.id}/duplicate`, { method: "POST", body: {} });
                  await loadBoard();
                  announce(`Shot '${sh.title}' diduplikasi.`);
                } catch (err) {
                  showError(err.message);
                }
              }
            }),
            el("button", {
              type: "button",
              className: "btn",
              "aria-label": `Pindahkan ${sh.title} ke atas`,
              disabled: i === 0 ? "disabled" : null,
              textContent: "Naik",
              onClick: () => reorderShot(sc, i, i - 1)
            }),
            el("button", {
              type: "button",
              className: "btn",
              "aria-label": `Pindahkan ${sh.title} ke bawah`,
              disabled: i === sc.shots.length - 1 ? "disabled" : null,
              textContent: "Turun",
              onClick: () => reorderShot(sc, i, i + 1)
            })
          ])
        ]);
        grid.appendChild(card);
      }
      container.appendChild(
        el("div", { className: "card" }, [
          el("div", { className: "card-header" }, [
            el("h3", { className: "sub-title", style: "margin:0;", textContent: `Adegan ${sc.ordinal + 1} · ${sc.title}` }),
            el("span", { className: "badge tabular", textContent: `${sc.shots.length} shot` })
          ]),
          grid
        ])
      );
    }
  }

  async function reorderShot(scene, fromIdx, toIdx) {
    const ids = scene.shots.map((s) => s.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    await api(`/api/v1/scenes/${scene.id}/reorder`, { method: "POST", body: { shot_ids: ids } });
    await loadBoard();
    announce("Urutan shot diperbarui.");
  }

  function selectShot(shot, { scroll = false, skipRender = false } = {}) {
    const rev = shot.active_revision || shot.activeRevision;
    const sameShot = state.selectedShotId === shot.id;
    state.selectedShotId = shot.id;
    document.getElementById("inspector-empty").hidden = true;
    const form = document.getElementById("form-shot-inspector");
    form.hidden = false;
    document.getElementById("insp-title").value = shot.title || "";
    document.getElementById("insp-mode").value = rev?.operation || "t2v";
    document.getElementById("insp-prompt").value = rev?.prompt || "";
    for (const [id, kind] of [["insp-image", "image"], ["insp-source-video", "video"]]) {
      const picker = document.getElementById(id);
      const previous = sameShot ? picker.value : "";
      clearNode(picker);
      picker.appendChild(el("option", { value: "", textContent: "Pilih dari Media" }));
      for (const asset of state.boardAssets.filter((item) => item.kind === kind)) {
        picker.appendChild(el("option", { value: asset.id, textContent: asset.relative_path.split("/").at(-1) }));
      }
      picker.value = rev?.refs?.find((ref) => ref.asset_id && kind === "image")?.asset_id ?? previous;
      if (picker.selectedIndex < 0) picker.value = "";
    }
    if (!skipRender) renderBoard();
    if (scroll) form.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }

  function findSelectedShot() {
    if (!state.board || !state.selectedShotId) return null;
    for (const sc of state.board.scenes || []) {
      const found = sc.shots.find((s) => s.id === state.selectedShotId);
      if (found) return found;
    }
    return null;
  }

  function findPreviousShotTakeId(targetShotId) {
    let prevTakeId = null;
    for (const sc of state.board?.scenes || []) {
      for (const s of sc.shots || []) {
        if (s.id === targetShotId) return prevTakeId;
        prevTakeId = s.selected_take_id || null;
      }
    }
    return null;
  }

  async function openPrepareRenderDialog(explicitShot = null) {
    const shot = (explicitShot && explicitShot.id ? explicitShot : null) || findSelectedShot() || state.board?.scenes?.[0]?.shots?.[0];
    if (!shot) return showError("Belum ada shot di storyboard. Tambahkan shot terlebih dahulu.");
    if (state.selectedShotId !== shot.id) selectShot(shot, { scroll: false });
    const rev = shot.active_revision || shot.activeRevision;
    const op = rev?.operation === "frame_chain" ? "i2v" : (rev?.operation || "t2v");
    const configuredSource = rev?.params?.source_shot_id;
    const sourceShot = state.board?.scenes?.flatMap((scene) => scene.shots).find((item) => item.id === configuredSource);
    const sourceTakeId = op === "native_extend" ? (configuredSource ? sourceShot?.selected_take_id : findPreviousShotTakeId(shot.id)) : undefined;
    const continuation = rev?.operation === "frame_chain";
    const previousTake = configuredSource ? sourceShot?.selected_take_id : findPreviousShotTakeId(shot.id);
    if (op === "native_extend" && !sourceTakeId) return showError("Pilih take sumber sebelum menyiapkan Native Extend.");
    const inputs = [];
    try {
      if (op === "i2v" && continuation) {
        if (!previousTake) throw new Error("Pilih take sumber sebelum membuat Frame Chaining.");
        let frame = state.derivedFirstFrames[shot.id];
        if (frame?.sourceTakeId !== previousTake) {
          const chain = await api(`/api/v1/shots/${shot.id}/extract-last-frame`, {
            method: "POST",
            body: { source_take_id: previousTake }
          });
          frame = { sourceTakeId: previousTake, assetId: chain.derivedAsset.id };
          state.derivedFirstFrames[shot.id] = frame;
        }
        inputs.push({ role: "first_frame", assetId: frame.assetId });
      } else if (["i2v", "r2v", "i2i"].includes(op)) {
        const imageId = document.getElementById("insp-image").value;
        if (!imageId && op !== "r2v") throw new Error("Pilih gambar referensi di Shot Inspector.");
        if (imageId) inputs.push({ role: op === "i2v" ? "first_frame" : "character", assetId: imageId });
      }
      const prepared = await api("/api/v1/render-plans", {
        method: "POST",
        body: {
          project_id: state.activeProjectId,
          shot_revision_id: shot.active_revision_id,
          operation: op,
          ...(sourceTakeId ? { source_take_id: sourceTakeId } : {}),
          ...(inputs.length > 0 ? { inputs } : {}),
          target_duration_ms: rev?.params?.duration_ms || 8000,
          prompt: rev?.prompt || shot.title,
          aspect: state.board.project.aspect
        }
      });
      showRenderPlan(prepared, shot.title);
    } catch (err) {
      showError(`Gagal menyiapkan kuota render: ${err.message}`);
    }
  }

  function showRenderPlan({ plan, quote, max_credits: cap }, title = "Shot") {
    if (plan.state !== "prepared" || Date.parse(plan.expires_at) <= Date.now() || quote.status !== "verified") {
      throw new Error("Render plan tidak siap atau sudah kedaluwarsa. Siapkan kuota baru.");
    }
    const request = JSON.parse(plan.request_json);
    state.pendingRenderPlan = plan;
    const body = document.getElementById("dlg-approve-body");
    clearNode(body);
    body.appendChild(el("p", { textContent: `${title} · ${request.engine} · ${request.operation} · ${request.aspect} · ${request.count} output` }));
    body.appendChild(el("p", { className: "tabular", textContent: `Maksimum ${cap} kredit · Berlaku hingga ${new Date(plan.expires_at).toLocaleTimeString()}` }));
    body.appendChild(el("pre", { className: "request-preview", textContent: JSON.stringify(request, null, 2) }));
    document.getElementById("chk-approve-explicit").checked = false;
    document.getElementById("btn-approve-submit").disabled = true;
    document.getElementById("dialog-approve-render").showModal();
  }

  async function loadCharactersAndAssets() {
    const [chars, assets] = await Promise.all([
      api(`/api/v1/projects/${state.activeProjectId}/characters`),
      api(`/api/v1/projects/${state.activeProjectId}/assets`)
    ]);
    const cList = document.getElementById("characters-list");
    clearNode(cList);
    for (const c of chars.characters || []) {
      cList.appendChild(el("div", { className: "card" }, [
        el("strong", { textContent: `${c.name} (v${c.version})` }),
        el("p", { className: "muted", textContent: c.description || "-" })
      ]));
    }
    const aList = document.getElementById("assets-list");
    clearNode(aList);
    if ((assets.assets || []).length === 0) {
      aList.appendChild(el("p", { className: "muted", textContent: "Belum ada aset media." }));
    } else {
      for (const a of assets.assets) {
        aList.appendChild(el("div", { className: "card" }, [
          el("strong", { textContent: `${a.kind} · ${a.origin} · ${a.bytes} B` }),
          el("div", { className: "muted tabular", textContent: `SHA-256: ${a.sha256.slice(0, 16)}...` })
        ]));
      }
    }
  }

  function openReconcileDialog(context) {
    state.reconciliation = context;
    document.getElementById("reconcile-evidence").textContent = JSON.stringify(context.attempts, null, 2);
    document.getElementById("reconcile-resolution").value = "failed_safe";
    document.getElementById("reconcile-resolution").disabled = context.flowAgent === true;
    document.getElementById("reconcile-note").value = "";
    document.getElementById("reconcile-amount").value = "";
    document.getElementById("dialog-reconcile").showModal();
  }

  document.getElementById("btn-reconcile-cancel").addEventListener("click", () => document.getElementById("dialog-reconcile").close());
  document.getElementById("form-reconcile").addEventListener("submit", async (event) => {
    event.preventDefault();
    const { url, flowAgent } = state.reconciliation;
    const operator_note = document.getElementById("reconcile-note").value.trim();
    const charge = document.getElementById("reconcile-amount").valueAsNumber;
    const resolution = document.getElementById("reconcile-resolution").value;
    if (!operator_note || !Number.isInteger(charge) || charge < 0 || (!flowAgent && resolution === "failed_safe" && charge !== 0)) {
      return showError("Catat hasil pemeriksaan dan jumlah kredit yang terverifikasi.");
    }
    try {
      const body = flowAgent ? { operator_note, charge_credits: charge } : { operator_note, resolution, charge_amount: charge };
      await api(url, { method: "POST", body });
      document.getElementById("dialog-reconcile").close();
      await Promise.all([loadQueue(), refreshHealthAndProjects()]);
      announce("Hasil rekonsiliasi tersimpan.");
    } catch (err) {
      showError(err.message);
    }
  });

  async function loadQueue() {
    const q = await api(`/api/v1/jobs${state.activeProjectId ? `?project_id=${encodeURIComponent(state.activeProjectId)}` : ""}`);
    const list = document.getElementById("queue-list");
    clearNode(list);
    document.getElementById("queue-badge").textContent = `Antrean: ${(q.jobs || []).filter((job) => ["QUEUED", "RUNNING", "SUBMITTING", "SUBMITTED", "DOWNLOADING"].includes(job.state)).length}`;
    if ((q.jobs || []).length === 0) {
      list.appendChild(el("p", { className: "muted", textContent: "Belum ada pekerjaan render." }));
      return;
    }
    for (const j of q.jobs) {
      const row = el("div", { className: "card" }, [
        el("div", { className: "card-header" }, [
          el("strong", { textContent: `Job ${j.id.slice(0, 8)} · ${j.kind}` }),
          el("span", { className: `badge ${j.state === "UNKNOWN" ? "badge-warning" : j.state === "COMPLETE" ? "badge-success" : ""}`, textContent: j.state })
        ]),
        el("p", { className: "muted", textContent: j.reason_code || j.stage || j.state })
      ]);
      const actions = el("div", { className: "row-actions" });
      const jobAction = (label, action, body = {}) => el("button", {
        type: "button", className: "btn", textContent: label, onClick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await api(`/api/v1/jobs/${j.id}/${action}`, { method: "POST", body });
            await loadQueue();
            await refreshHealthAndProjects();
          } catch (err) {
            showError(err.message);
            button.disabled = false;
          }
        }
      });
      if (j.state === "QUEUED") actions.appendChild(jobAction("Jalankan render disetujui", "run"));
      if (["QUEUED", "RUNNING", "SUBMITTING", "SUBMITTED"].includes(j.state)) {
        actions.appendChild(jobAction(["QUEUED", "RUNNING"].includes(j.state) ? "Batalkan" : "Hentikan pemantauan lokal", "cancel"));
      }
      if (j.state === "DOWNLOAD_FAILED") actions.appendChild(jobAction("Pulihkan unduhan", "recover-download"));
      if (["UNKNOWN", "ABANDONED"].includes(j.state)) {
        row.appendChild(el("p", { className: "muted", textContent: "Provider mungkin sudah memproses dan menagih. Periksa riwayat provider sebelum mencatat hasil." }));
        actions.appendChild(el("button", { type: "button", className: "btn", textContent: "Tinjau bukti & rekonsiliasi", onClick: async () => {
          try {
            const { attempts } = await api(`/api/v1/jobs/${j.id}`);
            openReconcileDialog({ attempts, url: `/api/v1/jobs/${j.id}/reconcile` });
          } catch (error) {
            showError(error.message);
          }
        } }));
      }
      row.appendChild(actions);
      list.appendChild(row);
    }
  }

  async function loadLedger() {
    const data = await api(`/api/v1/projects/${state.activeProjectId}/ledger`);
    const box = document.getElementById("ledger-summary");
    clearNode(box);
    const p = data.projection;
    box.appendChild(el("p", { className: "tabular", textContent: `Reservasi: ${p.activeReserves} · Tercatat: ${p.confirmedCharges} · Ditahan: ${p.unknownHolds} · Sisa anggaran: ${p.remainingProjectBudget ?? "Tanpa batas"}` }));
    for (const entry of data.events) {
      box.appendChild(el("p", { className: "muted", textContent: `${new Date(entry.created_at).toLocaleString()} · ${entry.event_type} · ${entry.amount} kredit · ${entry.certainty}` }));
    }
  }

  function collectSelectedVideoTakes() {
    return (state.board?.scenes || []).flatMap((scene) => scene.shots.flatMap((shot) => {
      const take = shot.takes?.find((item) => item.id === shot.selected_take_id && item.mime?.startsWith("video/"));
      return take ? [{ ...take, shotTitle: shot.title }] : [];
    }));
  }

  function renderTimelineClips() {
    const summary = document.getElementById("timeline-summary");
    clearNode(summary);
    const updateDuration = () => {
      const duration = state.timelineClips.reduce((total, clip) => total + Math.max(0, clip.out_ms - clip.in_ms), 0);
      document.getElementById("timeline-duration-badge").textContent = `Durasi perkiraan: ${(duration / 1000).toFixed(1)} dtk`;
    };
    updateDuration();
    if (!state.timelineClips.length) {
      summary.textContent = "Pilih take video di Storyboard untuk menyusun timeline.";
      return;
    }
    state.timelineClips.forEach((clip, index) => {
      const duration = clip.duration_ms / 1000;
      const trimField = (key, label) => {
        const input = el("input", { type: "number", step: "0.001", min: 0, max: duration, value: clip[key] / 1000 });
        input.addEventListener("input", () => {
          clip[key] = Math.round(input.valueAsNumber * 1000);
          updateDuration();
        });
        return el("label", { className: "field" }, [label, input]);
      };
      const move = (offset, label) => el("button", { type: "button", className: "btn",
        disabled: state.timelineClips[index + offset] ? null : "", textContent: label, onClick: () => {
          const next = index + offset;
          [state.timelineClips[index], state.timelineClips[next]] = [state.timelineClips[next], state.timelineClips[index]];
          renderTimelineClips();
        }
      });
      summary.appendChild(el("div", { className: "card" }, [
        el("strong", { textContent: `${index + 1}. ${clip.shotTitle} · Take #${clip.take_no} · ${duration.toFixed(2)} dtk` }),
        el("div", { className: "form-grid" }, [trimField("in_ms", "Mulai (detik)"), trimField("out_ms", "Akhir (detik)")]),
        el("div", { className: "row-actions" }, [move(-1, "Naik"), move(1, "Turun")])
      ]));
    });
  }

  async function loadTimelineView() {
    const projectId = state.activeProjectId;
    if (!projectId) return;
    const [, { assets }] = await Promise.all([loadBoard(), api(`/api/v1/projects/${projectId}/assets?kind=audio`)]);
    if (projectId !== state.activeProjectId) return;
    const selected = collectSelectedVideoTakes();
    const current = new Set(selected.map((take) => take.id));
    state.timelineClips = state.timelineClips.filter((take) => current.has(take.id));
    const previous = new Set(state.timelineClips.map((take) => take.id));
    state.timelineClips.push(...selected.filter((take) => !previous.has(take.id)).map((take) => ({ ...take, in_ms: 0, out_ms: take.duration_ms })));
    renderTimelineClips();
    const audioBox = document.getElementById("timeline-audio");
    if (audioBox.dataset.projectId === projectId) {
      for (const select of audioBox.querySelectorAll("select")) {
        const old = select.value;
        clearNode(select);
        select.appendChild(el("option", { value: "", textContent: "Tanpa audio tambahan" }));
        for (const asset of assets) select.appendChild(el("option", { value: asset.id, textContent: asset.relative_path.split("/").at(-1) }));
        select.value = assets.some((asset) => asset.id === old) ? old : "";
      }
      state.timelineAudio = assets;
      return;
    }
    state.timelineAudio = assets;
    audioBox.dataset.projectId = projectId;
    clearNode(audioBox);
    for (const [track, label] of [["narration", "Narasi"], ["music", "Musik"]]) {
      const select = el("select", { id: `audio-${track}` }, [
        el("option", { value: "", textContent: "Tanpa audio tambahan" }),
        ...assets.map((asset) => el("option", { value: asset.id, textContent: asset.relative_path.split("/").at(-1) }))
      ]);
      audioBox.appendChild(el("label", { className: "field" }, [label, select]));
      audioBox.appendChild(el("label", { className: "field" }, [`Gain ${label} (dB)`,
        el("input", { id: `audio-${track}-gain`, type: "number", min: "-60", max: "12", step: "1", value: track === "music" ? "-12" : "0" })
      ]));
    }
  }

  async function loadSettings() {
    const [engines, creative] = await Promise.all([api("/api/v1/providers"), api("/api/v1/creative/providers")]);
    const box = document.getElementById("settings-providers");
    clearNode(box);
    box.appendChild(el("h3", { className: "sub-title", textContent: "Render Engines" }));
    for (const [id, info] of Object.entries(engines.providers || {})) {
      box.appendChild(el("div", { className: "card" }, [
        el("strong", { textContent: `${id} (${info.version || "unknown"})` }),
        el("span", { className: "badge", style: "margin-left:8px;", textContent: info.ready ? "Siap" : "Nonaktif / NOT_LIVETESTED" })
      ]));
    }
    box.appendChild(el("h3", { className: "sub-title", style: "margin-top:16px;", textContent: "Creative Providers" }));
    for (const cp of creative.providers || []) {
      box.appendChild(el("div", { className: "card" }, [
        el("strong", { textContent: `${cp.id} · ${cp.models.join(", ")}` }),
        el("span", { className: "badge", style: "margin-left:8px;", textContent: cp.isLocal ? "Lokal" : "Perlu Persetujuan Eksplisit" })
      ]));
    }
    await loadRecentLogs();
  }

  async function loadRecentLogs() {
    try {
      const data = await api("/api/v1/logs/recent?limit=40");
      const pathEl = document.getElementById("log-file-path");
      if (pathEl && data.log_path) pathEl.textContent = `Lokasi log teredaksi: ${data.log_path}`;
      const box = document.getElementById("live-logs-box");
      clearNode(box);
      if (!data.entries || data.entries.length === 0) {
        box.appendChild(el("p", { className: "muted", textContent: "Belum ada entri log." }));
        return;
      }
      for (const entry of [...data.entries].reverse()) {
        box.appendChild(
          el("div", { className: "card" }, [
            el("div", { className: "row-actions", style: "justify-content:space-between;" }, [
              el("strong", { textContent: `${entry.event} (${entry.level || "info"})` }),
              el("span", { className: "muted tabular", textContent: entry.timestamp_utc || "" })
            ]),
            el("div", { className: "muted", textContent: `${entry.error_code ? `[${entry.error_code}] ` : ""}${entry.summary || ""}` })
          ])
        );
      }
    } catch (err) {
      showError(`Gagal memuat log: ${err.message}`);
    }
  }

  // Event Wiring
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.getElementById("theme-toggle").addEventListener("click", () => {
    const root = document.documentElement;
    const isDark = root.getAttribute("data-theme") === "dark";
    root.setAttribute("data-theme", isDark ? "light" : "dark");
    document.getElementById("theme-toggle").textContent = isDark ? "Tema Gelap" : "Tema Terang";
  });

  document.getElementById("project-switcher").addEventListener("change", (e) => {
    activateProject(e.target.value || null);
    switchView(state.currentView);
  });

  document.getElementById("btn-demo-mock").addEventListener("click", createDemoMockProject);
  document.getElementById("btn-goto-story").addEventListener("click", () => switchView("story"));

  document.getElementById("form-create-project").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const created = await api("/api/v1/projects", {
        method: "POST",
        body: {
          title: document.getElementById("new-proj-title").value.trim(),
          aspect: document.getElementById("new-proj-aspect").value,
          target_ms: Number(document.getElementById("new-proj-target").value) * 1000
        }
      });
      activateProject(created.project.id);
      document.getElementById("new-proj-title").value = "";
      await refreshHealthAndProjects();
      announce("Proyek baru dibuat.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.querySelectorAll("[data-plan-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.planningMode = btn.dataset.planMode;
      document.querySelectorAll("[data-plan-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      document.getElementById("manual-import-panel").hidden = state.planningMode === "full_ai";
      document.getElementById("creative-provider").disabled = state.planningMode === "manual";
      document.getElementById("btn-generate-proposal").textContent = state.planningMode === "full_ai" ? "Buat Proposal AI" : "Simpan Brief Lokal";
      renderProposalTabs();
    });
  });

  document.querySelectorAll("[data-story-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeStoryTab = btn.dataset.storyTab;
      document.querySelectorAll("[data-story-tab]").forEach((b) => b.setAttribute("aria-selected", String(b === btn)));
      renderProposalTabs();
    });
  });

  document.getElementById("btn-toggle-manual-import").addEventListener("click", () => {
    const panel = document.getElementById("manual-import-panel");
    panel.hidden = !panel.hidden;
  });

  async function saveBriefFromForm() {
    if (!state.activeProjectId) {
      const created = await api("/api/v1/projects", {
        method: "POST",
        body: { title: document.getElementById("brief-title").value.trim() || "Proyek Cerita", aspect: document.getElementById("brief-aspect").value }
      });
      activateProject(created.project.id);
      await refreshHealthAndProjects();
    }
    const { brief } = await api(`/api/v1/projects/${state.activeProjectId}/story-briefs`, {
      method: "POST",
      body: {
        schema_version: 1,
        title: document.getElementById("brief-title").value.trim(),
        prompt: document.getElementById("brief-prompt").value.trim(),
        aspect: document.getElementById("brief-aspect").value,
        target_duration_ms: Number(document.getElementById("brief-duration").value),
        language: document.getElementById("brief-lang").value.trim()
      }
    });
    state.latestBrief = brief;
    state.briefs.unshift(brief);
    return brief;
  }

  const creativeProvider = () => document.getElementById("creative-provider").value;
  const lockedFields = () => [...document.querySelectorAll("[data-lock-field]:checked")].map((input) => input.dataset.lockField);
  const sections = { cerita: "story", karakter: "characters", set: "environments", storyboard: "storyboard", prompts: "production" };

  function showCreativeConsent({ run, preview }) {
    if (run.state !== "PREPARED" || !preview) {
      throw new Error("Permintaan ini belum memiliki pratinjau yang valid untuk disetujui.");
    }
    state.pendingCreativeRun = run;
    const isFlowAgent = run.provider === "flow_agent";
    const dialog = document.getElementById(isFlowAgent ? "dialog-flow-agent-consent" : "dialog-creative-consent");
    const body = document.getElementById(isFlowAgent ? "dlg-fa-body" : "dlg-cr-body");
    const button = document.getElementById(isFlowAgent ? "btn-fa-send" : "btn-cr-submit");
    const consent = document.getElementById(isFlowAgent ? "chk-fa-explicit" : "chk-cr-explicit");
    const request = JSON.parse(run.request_json);
    if (!isFlowAgent) {
      const local = ["mock", "local"].includes(run.provider);
      document.getElementById("dlg-cr-title").textContent = local ? "Jalankan proposal lokal" : "Persetujuan query Creative Provider";
      document.getElementById("creative-consent-description").textContent = local
        ? "Permintaan diproses di komputer ini."
        : "Mengirim satu permintaan teks ke API eksternal. Biaya API terpisah dari kredit Google Flow.";
      button.textContent = local ? "Jalankan di komputer ini" : "Kirim 1 Permintaan";
    }
    clearNode(body);
    body.appendChild(el("p", { textContent: `Provider ${run.provider} · Model ${run.model}` }));
    body.appendChild(el("p", { textContent: `Batas ${isFlowAgent ? "lokal" : "permintaan"} · Input ${run.max_input_tokens} · Output ${run.max_output_tokens} token` }));
    if (isFlowAgent) {
      const context = request.flowAgentContext;
      body.appendChild(el("p", { textContent: `Akun ${context.accountId} · Proyek ${context.flowProjectId} · Sesi ${context.sessionId} · Konfirmasi Always` }));
    }
    body.appendChild(el("pre", { className: "request-preview", textContent: preview.text ?? JSON.stringify(preview.messages, null, 2) }));
    consent.checked = false;
    button.disabled = true;
    dialog.showModal();
  }

  async function prepareCreative(briefId, refinement = {}) {
    const provider = creativeProvider();
    if (provider === "mcp_handoff") {
      document.getElementById("manual-import-panel").hidden = false;
      return announce("Gunakan impor JSON untuk memasukkan proposal dari agen lain.");
    }
    let context;
    if (provider === "flow_agent") {
      const { flow_agent: flowAgent } = await api("/api/v1/creative/providers");
      const readiness = flowAgent.readiness;
      if (!readiness.ready || !readiness.raw) {
        document.getElementById("manual-import-panel").hidden = false;
        throw new Error(`Flow Agent ${readiness.status}. Salin prompt ke Flow lalu impor hasil JSON secara manual.`);
      }
      const raw = readiness.raw;
      context = {
        accountId: raw.accountId,
        flowProjectId: raw.flowProjectId,
        sessionId: raw.sessionId,
        capabilityFingerprint: raw.capabilityFingerprint,
        confirmationPolicy: "always",
        purpose: "planning_only",
        maxQueries: 1,
        maxInputChars: 64000,
        maxResponseChars: 60000
      };
    }
    const result = await api(`/api/v1/projects/${state.activeProjectId}/creative-runs/prepare`, {
      method: "POST",
      body: { brief_id: briefId, provider, ...refinement, flow_agent_context: context, execute_now: provider === "mock" || provider === "local" }
    });
    if (result.proposal) {
      showProposal(result.proposal);
      announce(`Revisi #${result.proposal.revision} dari ${provider} · ${result.proposal.status}.`);
    } else if (result.requiresConsent) {
      showCreativeConsent(result);
    } else {
      throw new Error(result.error || `Provider berakhir pada status ${result.run?.state}.`);
    }
  }

  document.getElementById("form-story-brief").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = document.getElementById("btn-generate-proposal");
    button.disabled = true;
    try {
      const brief = await saveBriefFromForm();
      if (state.planningMode !== "full_ai") {
        document.getElementById("manual-import-panel").hidden = false;
        return announce("Brief tersimpan lokal. Impor proposal atau lanjutkan dari revisi yang ada.");
      }
      await prepareCreative(brief.id);
    } catch (err) {
      showError(err.message);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("manual-json-file").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) return showError("File StoryPlan melebihi 512 KiB.");
    document.getElementById("manual-json-input").value = await file.text();
  });

  document.getElementById("btn-import-json").addEventListener("click", async () => {
    try {
      if (!state.latestBrief) await saveBriefFromForm();
      const raw = document.getElementById("manual-json-input").value;
      const res = await api(`/api/v1/projects/${state.activeProjectId}/story-proposals`, {
        method: "POST",
        body: { brief_id: state.latestBrief.id, origin: "manual", raw_json_text: raw }
      });
      showProposal(res.proposal);
      announce("Proposal JSON manual tervalidasi dan diimpor.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-apply-proposal").addEventListener("click", async () => {
    try {
      if (!state.latestProposal) return;
      const proj = await api(`/api/v1/projects/${state.activeProjectId}`);
      await api(`/api/v1/story-proposals/${state.latestProposal.id}/apply`, {
        method: "POST",
        headers: { "idempotency-key": `ui-apply-${state.latestProposal.id}` },
        body: { expected_project_version: proj.project.version, plan_hash: state.latestProposal.plan_hash, mode: "append" }
      });
      switchView("board");
      announce("Proposal diterapkan ke Storyboard tanpa memulai render.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-prepare-selected").addEventListener("click", openPrepareRenderDialog);
  document.getElementById("btn-insp-prepare").addEventListener("click", openPrepareRenderDialog);
  document.getElementById("btn-insp-chain").addEventListener("click", async () => {
    const shot = findSelectedShot();
    if (!shot) return showError("Pilih satu shot terlebih dahulu.");
    const prevTake = findPreviousShotTakeId(shot.id);
    if (!prevTake) return showError("Render & pilih take pada shot sebelumnya terlebih dahulu untuk mengekstrak frame terakhir.");
    try {
      const chain = await api(`/api/v1/shots/${shot.id}/extract-last-frame`, {
        method: "POST",
        body: { source_take_id: prevTake }
      });
      state.derivedFirstFrames[shot.id] = { sourceTakeId: prevTake, assetId: chain.derivedAsset.id };
      announce(`Frame terakhir diekstrak (${chain.derivedAsset.width}×${chain.derivedAsset.height} PNG). ${chain.audioCaveat}`);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-add-caption").addEventListener("click", () => {
    const row = el("div", { className: "form-grid caption-row" }, [
      el("label", { className: "field" }, ["Mulai subtitle (detik)", el("input", { "data-caption": "start", type: "number", min: 0, step: "0.001", value: 0 })]),
      el("label", { className: "field" }, ["Akhir subtitle (detik)", el("input", { "data-caption": "end", type: "number", min: 0, step: "0.001", value: 2 })]),
      el("label", { className: "field" }, ["Teks subtitle", el("input", { "data-caption": "text", type: "text" })])
    ]);
    row.appendChild(el("button", { type: "button", className: "btn", textContent: "Hapus subtitle", onClick: () => row.remove() }));
    document.getElementById("timeline-captions").appendChild(row);
  });

  document.getElementById("btn-export-mp4").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    if (!state.activeProjectId) return showError("Pilih proyek terlebih dahulu.");
    const chosen = state.timelineClips;
    if (!chosen.length) return showError("Pilih minimal satu take video pada Storyboard.");
    button.disabled = true;
    try {
      const audio_clips = ["narration", "music"].flatMap((track) => {
        const selected = state.timelineAudio.find((asset) => asset.id === document.getElementById(`audio-${track}`)?.value);
        if (!selected) return [];
        const field = document.getElementById(`audio-${track}-gain`);
        if (!field.checkValidity() || !Number.isFinite(field.valueAsNumber)) throw new Error("Gain audio di luar rentang.");
        return [{ track, asset_id: selected.id, gain_db: field.valueAsNumber }];
      });
      const captions = [...document.querySelectorAll(".caption-row")].map((row) => {
        const startMs = Math.round(row.querySelector('[data-caption="start"]').valueAsNumber * 1000);
        const endMs = Math.round(row.querySelector('[data-caption="end"]').valueAsNumber * 1000);
        const text = row.querySelector('[data-caption="text"]').value.trim();
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || !text) {
          throw new Error("Lengkapi teks dan waktu subtitle yang valid.");
        }
        return { startMs, endMs, text };
      });
      announce("Menyusun timeline dan mengekspor MP4 lokal.");
      const tlRes = await api(`/api/v1/projects/${state.activeProjectId}/timelines`, {
        method: "POST",
        body: {
          take_ids: chosen.map((take) => take.id),
          selected_only: true,
          trims: Object.fromEntries(chosen.map((take) => [take.id, { in_ms: take.in_ms, out_ms: take.out_ms }])),
          audio_clips,
          settings: { aspect: state.board?.project?.aspect || "16:9" }
        }
      });
      const preset = document.getElementById("export-preset").value;
      const opening = document.getElementById("export-caption").value.trim();
      if (opening) captions.unshift({ startMs: 0, endMs: Math.min(5000, tlRes.timeline.video_duration_ms), text: opening });
      const expRes = await api(`/api/v1/timelines/${tlRes.timeline.id}/export`, {
        method: "POST",
        body: { preset, fit: "contain", fps: 30, captions, burn_captions: document.getElementById("burn-captions").checked }
      });

      // Fetch playable MP4 using authenticated header into safe local Blob URL (no token in URL!)
      const videoRes = await fetch(`/api/v1/assets/${expRes.asset.id}/content`, { headers: { "x-flow-token": TOKEN } });
      if (!videoRes.ok) throw new Error("File MP4 tidak bisa dibaca.");
      const blob = await videoRes.blob();
      if (state.lastExportBlobUrl) URL.revokeObjectURL(state.lastExportBlobUrl);
      state.lastExportBlobUrl = URL.createObjectURL(blob);

      const box = document.getElementById("export-result");
      clearNode(box);
      box.hidden = false;
      box.appendChild(el("h3", { className: "sub-title", textContent: `Export MP4 Selesai (${(expRes.probe.durationMs / 1000).toFixed(1)} detik · ${expRes.probe.width}×${expRes.probe.height})` }));
      box.appendChild(el("video", { controls: "controls", src: state.lastExportBlobUrl, style: "width:100%;max-height:360px;border-radius:8px;background:#000;" }));
      box.appendChild(
        el("div", { className: "row-actions", style: "margin-top:10px;" }, [
          el("a", { className: "btn btn-primary", href: state.lastExportBlobUrl, download: `ai-video-studio-${Math.round(expRes.probe.durationMs / 1000)}s.mp4`, textContent: "Unduh MP4" }),
          el("span", { className: "muted tabular", textContent: `SHA-256: ${expRes.asset.sha256.slice(0, 16)}... · Manifest: ${expRes.manifestPath}` })
        ])
      );
      announce(`Export MP4 selesai (${(expRes.probe.durationMs / 1000).toFixed(1)} detik, 0 kredit).`);
    } catch (err) {
      showError(`Gagal export MP4: ${err.message}`);
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById("chk-approve-explicit").addEventListener("change", (e) => {
    document.getElementById("btn-approve-submit").disabled = !e.target.checked;
  });
  document.getElementById("btn-approve-cancel").addEventListener("click", () => {
    document.getElementById("dialog-approve-render").close();
  });
  document.getElementById("btn-approve-submit").addEventListener("click", async () => {
    try {
      const plan = state.pendingRenderPlan;
      const nonceRes = await api("/api/v1/ui-nonces", { method: "POST", body: { purpose: "render_approve", entity_id: plan.id } });
      const { job } = await api(`/api/v1/render-plans/${plan.id}/approve`, {
        method: "POST",
        headers: { "idempotency-key": `approve-${plan.id}` },
        body: {
          request_hash: plan.request_hash,
          max_credits: plan.quote_amount,
          approval_nonce: nonceRes.nonce,
          confirm: true,
          execute_now: true
        }
      });
      document.getElementById("dialog-approve-render").close();
      await loadQueue();
      await loadBoard();
      announce(job.state === "COMPLETE" ? "Render selesai. Pilih take di Storyboard." : `Status render: ${job.state}.`);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-refresh-queue").addEventListener("click", loadQueue);

  document.getElementById("btn-import-take").addEventListener("click", async () => {
    const shot = findSelectedShot();
    const assetId = document.getElementById("insp-source-video").value;
    if (!shot || !assetId) return showError("Pilih shot dan video dari Media.");
    try {
      const { take } = await api(`/api/v1/shots/${shot.id}/import-take`, {
        method: "POST",
        body: { asset_id: assetId, expected_shot_version: shot.version }
      });
      await loadBoard();
      announce(`Take #${take.take_no} ditambahkan dari video lokal. Tinjau dan pilih jika akan dipakai.`);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("form-shot-inspector").addEventListener("submit", async (e) => {
    e.preventDefault();
    const shot = findSelectedShot();
    if (!shot) return;
    try {
      await api(`/api/v1/shots/${shot.id}`, {
        method: "PATCH",
        body: {
          expected_version: shot.version,
          title: document.getElementById("insp-title").value.trim(),
          operation: document.getElementById("insp-mode").value,
          prompt: document.getElementById("insp-prompt").value.trim()
        }
      });
      await loadBoard();
      announce("Revisi shot baru tersimpan.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-add-scene").addEventListener("click", async () => {
    if (!state.activeProjectId) return showError("Pilih atau buat proyek terlebih dahulu.");
    try {
      const n = (state.board?.scenes?.length || 0) + 1;
      await api(`/api/v1/projects/${state.activeProjectId}/scenes`, { method: "POST", body: { title: `Adegan ${n}` } });
      await loadBoard();
      announce(`Adegan ${n} ditambahkan.`);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-add-shot").addEventListener("click", async () => {
    if (!state.activeProjectId) return showError("Pilih atau buat proyek terlebih dahulu.");
    try {
      let sceneId = state.board?.scenes?.[state.board.scenes.length - 1]?.id;
      if (!sceneId) {
        const sc = await api(`/api/v1/projects/${state.activeProjectId}/scenes`, { method: "POST", body: { title: "Adegan 1" } });
        sceneId = sc.scene.id;
      }
      await api(`/api/v1/scenes/${sceneId}/shots`, {
        method: "POST",
        body: { title: "Shot Baru", operation: "t2v", prompt: "Deskripsikan adegan dan gerakan kamera..." }
      });
      await loadBoard();
      announce("Shot baru ditambahkan.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-refine-section").addEventListener("click", async (event) => {
    if (!state.latestProposal || state.planningMode === "manual") return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const section = document.getElementById("refine-whole").checked ? null : sections[state.activeStoryTab];
      await prepareCreative(state.latestProposal.brief_id, {
        prior_proposal_id: state.latestProposal.id,
        section,
        target_shot_id: ["storyboard", "production"].includes(section) ? document.getElementById("refine-shot").value || null : null,
        locked_fields: lockedFields(),
        instructions: document.getElementById("refine-instruction").value.trim()
      });
    } catch (err) {
      showError(err.message);
    } finally {
      button.disabled = state.planningMode === "manual" || state.latestProposal?.status === "invalid";
    }
  });

  document.getElementById("proposal-history").addEventListener("change", (event) => {
    state.latestProposal = state.proposals.find((item) => item.id === event.target.value);
    renderProposalTabs();
  });

  document.getElementById("btn-proposal-edit").addEventListener("click", () => {
    const plan = JSON.parse(state.latestProposal.plan_json);
    state.editingFields = {
      cerita: ["title", "synopsis", "story_beats", "script"],
      karakter: ["characters"],
      set: ["environments"],
      storyboard: ["scenes"],
      prompts: ["scenes", "assumptions", "warnings"]
    }[state.activeStoryTab];
    const editor = document.getElementById("proposal-edit-json");
    editor.value = JSON.stringify(Object.fromEntries(state.editingFields.map((key) => [key, plan[key]])), null, 2);
    document.getElementById("form-proposal-edit").hidden = false;
    editor.focus();
  });

  async function saveProposalRevision(parentId, plan) {
    const { proposal } = await api(`/api/v1/story-proposals/${parentId}/revisions`, {
      method: "POST",
      body: { plan, locked_fields: lockedFields() }
    });
    showProposal(proposal);
    announce(`Revisi #${proposal.revision} tersimpan. Gunakan Terapkan untuk memperbarui storyboard.`);
  }

  document.getElementById("form-proposal-edit").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const edited = JSON.parse(document.getElementById("proposal-edit-json").value);
      if (!edited || Array.isArray(edited) || typeof edited !== "object" ||
          Object.keys(edited).some((key) => !state.editingFields.includes(key))) {
        throw new Error("Edit hanya field pada bagian ini.");
      }
      const plan = { ...JSON.parse(state.latestProposal.plan_json), ...edited };
      await saveProposalRevision(state.latestProposal.id, plan);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-proposal-revert").addEventListener("click", async () => {
    try {
      await saveProposalRevision(state.proposals[0].id, JSON.parse(state.latestProposal.plan_json));
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-copy-flow-prompt").addEventListener("click", async () => {
    try {
      const brief = await saveBriefFromForm();
      const { text } = await api(`/api/v1/projects/${state.activeProjectId}/flow-agent-manual-prompt`, {
        method: "POST",
        body: { brief_id: brief.id }
      });
      try {
        await navigator.clipboard.writeText(text);
        announce("Prompt dan skema StoryPlan disalin untuk penggunaan manual di Flow.");
      } catch {
        document.getElementById("manual-import-panel").hidden = false;
        const output = document.getElementById("manual-flow-prompt");
        output.hidden = false;
        output.value = text;
        output.select();
        announce("Salin prompt dan skema dari kotak yang tersedia.");
      }
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("form-create-char").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.activeProjectId) return showError("Pilih proyek terlebih dahulu.");
    try {
      await api(`/api/v1/projects/${state.activeProjectId}/characters`, {
        method: "POST",
        body: {
          name: document.getElementById("char-name").value.trim(),
          description: document.getElementById("char-desc").value.trim()
        }
      });
      document.getElementById("char-name").value = "";
      document.getElementById("char-desc").value = "";
      await loadCharactersAndAssets();
      announce("Karakter disimpan.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-open-media").addEventListener("click", () => switchView("characters"));
  document.getElementById("btn-open-settings").addEventListener("click", () => switchView("settings"));
  document.getElementById("btn-refresh-logs").addEventListener("click", loadRecentLogs);
  document.getElementById("btn-workspace-backup").addEventListener("click", async () => {
    try {
      const bak = await api("/api/v1/workspace/backup", { method: "POST", body: {} });
      announce(`Backup selesai: ${bak.backup_id} (${bak.asset_count} aset; profil/rahasia dikecualikan).`);
      await loadRecentLogs();
    } catch (err) {
      showError(`Gagal backup workspace: ${err.message}`);
    }
  });

  document.getElementById("upload-asset-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!state.activeProjectId) return showError("Pilih atau buat proyek terlebih dahulu.");
    try {
      const query = new URLSearchParams({ filename: file.name, mime: file.type });
      const response = await fetch(`/api/v1/projects/${state.activeProjectId}/assets?${query}`, {
        method: "POST",
        headers: { "x-flow-token": TOKEN, "content-type": file.type || "application/octet-stream" },
        body: file
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error?.message || `HTTP ${response.status}`);
      }
      e.target.value = "";
      await loadCharactersAndAssets();
      announce(`File '${file.name}' berhasil diunggah dan diverifikasi.`);
    } catch (err) {
      showError(`Gagal mengunggah media: ${err.message}`);
    }
  });

  for (const [checkId, submitId, cancelId, dialogId] of [
    ["chk-cr-explicit", "btn-cr-submit", "btn-cr-cancel", "dialog-creative-consent"],
    ["chk-fa-explicit", "btn-fa-send", "btn-fa-cancel", "dialog-flow-agent-consent"]
  ]) {
    const dialog = document.getElementById(dialogId);
    const button = document.getElementById(submitId);
    const check = document.getElementById(checkId);
    check.addEventListener("change", () => { button.disabled = !check.checked; });
    document.getElementById(cancelId).addEventListener("click", () => dialog.close());
    button.addEventListener("click", async () => {
      const run = state.pendingCreativeRun;
      if (!run || !check.checked) return;
      button.disabled = true;
      check.disabled = true;
      try {
        const nonce = await api("/api/v1/ui-nonces", { method: "POST", body: { purpose: "creative_consent", entity_id: run.id } });
        const result = await api(`/api/v1/creative-runs/${run.id}/confirm`, {
          method: "POST",
          body: { request_hash: run.request_hash, confirm: true, consent_nonce: nonce.nonce }
        });
        dialog.close();
        if (result.proposal) {
          showProposal(result.proposal);
          announce(`Proposal dari ${run.provider} · ${result.proposal.status}.`);
        } else {
          await refreshHealthAndProjects();
          showError(result.reasonCode || result.error || `Provider berakhir pada status ${result.run?.state}.`);
        }
      } catch (err) {
        dialog.close();
        showError(err.message);
      } finally {
        check.disabled = false;
      }
    });
  }

  async function start() {
    await refreshHealthAndProjects();
    const params = new URLSearchParams(location.search);
    try {
      const renderId = params.get("review_plan");
      const creativeId = params.get("review_creative_run");
      if (renderId) {
        const result = await api(`/api/v1/render-plans/${encodeURIComponent(renderId)}`);
        activateProject(result.plan.project_id);
        renderProjectSwitcher();
        switchView("board");
        showRenderPlan(result);
      } else if (creativeId) {
        const result = await api(`/api/v1/creative-runs/${encodeURIComponent(creativeId)}`);
        activateProject(result.run.project_id);
        renderProjectSwitcher();
        switchView("story");
        showCreativeConsent(result);
      }
    } catch (err) {
      showError(err.message);
    }
  }

  start();
  setInterval(() => {
    if (state.currentView === "queue" && document.visibilityState === "visible") {
      loadQueue().catch((err) => showError(err.message));
    }
  }, 4000);
})();

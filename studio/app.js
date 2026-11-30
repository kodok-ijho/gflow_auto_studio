/* AI Video Studio — Frontend Controller (Zero external dependencies, strictly escaped DOM rendering) */
(() => {
  const TOKEN = document.body.dataset.studioToken || "";
  const state = {
    currentView: "home",
    projects: [],
    activeProjectId: null,
    board: null,
    selectedShotId: null,
    planningMode: "full_ai",
    activeStoryTab: "cerita",
    latestBrief: null,
    latestProposal: null,
    pendingRenderPlan: null,
    pendingFlowAgentRun: null,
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
      const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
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
    if (viewName === "queue") loadQueue();
    if (viewName === "timeline" && state.activeProjectId) loadTimelineView();
    if (viewName === "credits" && state.activeProjectId) loadLedger();
    if (viewName === "settings") loadSettings();
  }

  async function loadStoryState() {
    if (!state.activeProjectId) return;
    try {
      const [briefsRes, propsRes] = await Promise.all([
        api(`/api/v1/projects/${state.activeProjectId}/story-briefs`),
        api(`/api/v1/projects/${state.activeProjectId}/story-proposals`)
      ]);
      state.latestBrief = briefsRes.briefs?.[0] || null;
      state.latestProposal = propsRes.proposals?.[0] || null;
      renderProposalTabs();
    } catch {
      // ignore if empty
    }
  }

  async function refreshHealthAndProjects() {
    try {
      const [health, projData, accData] = await Promise.all([
        fetch("/api/v1/health").then((r) => r.json()),
        api("/api/v1/projects"),
        api("/api/v1/accounts")
      ]);
      const modeBadge = document.getElementById("mode-badge");
      modeBadge.textContent = health.mode === "mock" ? "MOCK · Offline Aman" : "LIVE · Terverifikasi";
      modeBadge.className = `badge ${health.mode === "mock" ? "badge-mock" : "badge-live"}`;

      const acc = accData.accounts?.[0];
      if (acc) {
        document.getElementById("account-badge").textContent = `Akun: ${acc.alias}`;
        document.getElementById("credits-badge").textContent = `Kredit: ${acc.balance_credits ?? "--"} (${acc.state})`;
        const incBanner = document.getElementById("incident-banner");
        incBanner.hidden = !acc.block_status?.blocked;
      }

      state.projects = projData.projects || [];
      renderProjects();
      if (!state.activeProjectId && state.projects.length > 0) {
        state.activeProjectId = state.projects[0].id;
      }
      renderProjectSwitcher();
    } catch (err) {
      showError(`Gagal memuat status studio: ${err.message}`);
    }
  }

  function renderProjectSwitcher() {
    const sel = document.getElementById("project-switcher");
    clearNode(sel);
    if (state.projects.length === 0) {
      sel.appendChild(el("option", { value: "", textContent: "Belum ada proyek" }));
      return;
    }
    for (const p of state.projects) {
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
            el("div", { className: "row-actions" }, [
              el("button", {
                type: "button",
                className: "btn btn-primary",
                textContent: "Buka Storyboard",
                onClick: () => { state.activeProjectId = p.id; renderProjectSwitcher(); switchView("board"); }
              }),
              el("button", {
                type: "button",
                className: "btn",
                textContent: "AI Story Studio",
                onClick: () => { state.activeProjectId = p.id; renderProjectSwitcher(); switchView("story"); }
              })
            ])
          ])
        ])
      );
    }
  }

  async function createDemoMockProject() {
    try {
      announce("Membuat proyek demo mock (4 shot)...");
      const created = await api("/api/v1/projects", {
        method: "POST",
        body: { title: "Demo Lingkungan Bersih (Mock)", aspect: "16:9", target_ms: 31000, budget_credits: 100 }
      });
      state.activeProjectId = created.project.id;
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

    if (!state.latestProposal) {
      badge.textContent = "Belum ada proposal";
      btnApply.disabled = true;
      btnRefine.disabled = true;
      box.appendChild(el("p", { className: "muted", textContent: "Buat atau impor proposal untuk meninjau 5 tab cerita." }));
      return;
    }

    const plan = JSON.parse(state.latestProposal.plan_json);
    badge.textContent = `Rev #${state.latestProposal.revision} · ${state.latestProposal.origin} · ${state.latestProposal.status === "valid" ? "Proposal Siap" : "Perlu Perbaikan"}`;
    btnApply.disabled = state.latestProposal.status !== "valid";
    btnRefine.disabled = false;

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
      state.board = await api(`/api/v1/projects/${state.activeProjectId}/board`);
      if (!findSelectedShot()) {
        const firstShot = state.board?.scenes?.[0]?.shots?.[0] || null;
        if (firstShot) {
          selectShot(firstShot, { scroll: false, skipRender: true });
        }
      }
      renderBoard();
    } catch (err) {
      showError(`Gagal memuat storyboard: ${err.message}`);
    }
  }

  function renderBoard() {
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
          ...(sh.takes && sh.takes.length > 0
            ? [
                el("div", { className: "row-actions" }, sh.takes.map((t) =>
                  el("button", {
                    type: "button",
                    className: `btn ${t.is_selected ? "btn-primary" : ""}`,
                    textContent: t.is_selected ? `Take #${t.take_no} (Terpilih)` : `Pilih Take #${t.take_no}`,
                    onClick: async () => {
                      try {
                        await api(`/api/v1/takes/${t.id}/select`, {
                          method: "POST",
                          body: { expected_shot_version: sh.version }
                        });
                        await loadBoard();
                        announce(`Take #${t.take_no} dipilih untuk ${sh.title}.`);
                      } catch (err) {
                        showError(err.message);
                      }
                    }
                  })
                ))
              ]
            : []),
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
            ...(sh.takes && sh.takes.length > 0
              ? [
                  el("button", {
                    type: "button",
                    className: "btn",
                    textContent: "Putar Take",
                    onClick: async () => {
                      try {
                        const t = sh.takes.find((x) => x.id === sh.selected_take_id) || sh.takes[0];
                        const r = await fetch(`/api/v1/assets/${t.asset_id}/content`, { headers: { "x-flow-token": TOKEN } });
                        const blobUrl = URL.createObjectURL(await r.blob());
                        const prevBox = card.querySelector(".shot-preview");
                        if (prevBox) {
                          clearNode(prevBox);
                          prevBox.appendChild(el("video", { controls: "controls", src: blobUrl }));
                        }
                      } catch (err) {
                        showError(`Gagal memuat preview take: ${err.message}`);
                      }
                    }
                  })
                ]
              : []),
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
    state.selectedShotId = shot.id;
    document.getElementById("inspector-empty").hidden = true;
    const form = document.getElementById("form-shot-inspector");
    form.hidden = false;
    document.getElementById("insp-title").value = shot.title || "";
    document.getElementById("insp-mode").value = rev?.operation || "t2v";
    document.getElementById("insp-prompt").value = rev?.prompt || "";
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
        prevTakeId = s.selected_take_id || s.takes?.[0]?.id || prevTakeId;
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
    const sourceTakeId = op === "native_extend" ? findPreviousShotTakeId(shot.id) : undefined;
    const inputs = [];
    if (op === "i2v") {
      let frameAssetId = state.derivedFirstFrames[shot.id];
      if (!frameAssetId) {
        const prevTake = findPreviousShotTakeId(shot.id);
        if (prevTake) {
          try {
            const chain = await api(`/api/v1/shots/${shot.id}/extract-last-frame`, {
              method: "POST",
              body: { source_take_id: prevTake }
            });
            frameAssetId = chain.derivedAsset?.id;
            if (frameAssetId) state.derivedFirstFrames[shot.id] = frameAssetId;
          } catch {
            // fallback to any image asset below
          }
        }
      }
      if (!frameAssetId) {
        const imgAssets = await api(`/api/v1/projects/${state.activeProjectId}/assets?kind=image`);
        frameAssetId = imgAssets.assets?.[0]?.id;
      }
      if (frameAssetId) {
        inputs.push({ role: "first_frame", assetId: frameAssetId });
      }
    }
    try {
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
      state.pendingRenderPlan = prepared.plan;
      const body = document.getElementById("dlg-approve-body");
      clearNode(body);
      body.appendChild(el("p", { textContent: `Shot: ${shot.title} · Provider: ${prepared.quote.engine || "mock"}` }));
      body.appendChild(el("p", { className: "tabular", textContent: `Batas maksimum: ${prepared.max_credits ?? "Tidak diketahui"} kredit · Berlaku hingga: ${prepared.plan.expires_at}` }));
      const chk = document.getElementById("chk-approve-explicit");
      const btn = document.getElementById("btn-approve-submit");
      chk.checked = false;
      btn.disabled = true;
      btn.textContent = `Setujui & masukkan antrean — maksimum ${prepared.max_credits ?? "?"} kredit`;
      document.getElementById("dialog-approve-render").showModal();
    } catch (err) {
      showError(`Gagal menyiapkan kuota render: ${err.message}`);
    }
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

  async function loadQueue() {
    const q = await api(`/api/v1/jobs${state.activeProjectId ? `?project_id=${encodeURIComponent(state.activeProjectId)}` : ""}`);
    const list = document.getElementById("queue-list");
    clearNode(list);
    document.getElementById("queue-badge").textContent = `Antrean: ${(q.jobs || []).length}`;
    if ((q.jobs || []).length === 0) {
      list.appendChild(el("p", { className: "muted", textContent: "Belum ada pekerjaan render." }));
      return;
    }
    for (const j of q.jobs) {
      const row = el("div", { className: "card" }, [
        el("div", { className: "card-header", style: "margin-bottom:4px;" }, [
          el("strong", { textContent: `Job ${j.id.slice(0, 8)} · ${j.kind}` }),
          el("span", { className: `badge ${j.state === "UNKNOWN" ? "badge-warning" : j.state === "COMPLETE" ? "badge-success" : ""}`, textContent: j.state })
        ]),
        j.state === "UNKNOWN"
          ? el("p", { className: "muted", textContent: "Status pengiriman belum pasti. Google mungkin sudah memproses dan menagih. Jangan ulangi." })
          : el("p", { className: "muted", textContent: `Tahap: ${j.stage || j.state}` })
      ]);
      list.appendChild(row);
    }
  }

  async function loadLedger() {
    const data = await api(`/api/v1/projects/${state.activeProjectId}/ledger`);
    const box = document.getElementById("ledger-summary");
    clearNode(box);
    const p = data.projection;
    box.appendChild(el("p", { className: "tabular", textContent: `Reserved: ${p.reserved} · Confirmed: ${p.charged} · Unknown Hold: ${p.unknownHeld} · Sisa Budget Proyek: ${p.remainingProjectBudget ?? "Tanpa batas"}` }));
  }

  function collectSelectedVideoTakes() {
    const takes = [];
    for (const sc of state.board?.scenes || []) {
      for (const sh of sc.shots || []) {
        const chosen = (sh.takes || []).find((t) => t.id === sh.selected_take_id) || (sh.takes || [])[0];
        if (chosen && chosen.mime && chosen.mime.startsWith("video/")) {
          takes.push({ shotTitle: sh.title, ...chosen });
        }
      }
    }
    return takes;
  }

  async function loadTimelineView() {
    if (!state.activeProjectId) return;
    await loadBoard();
    const chosen = collectSelectedVideoTakes();
    const summary = document.getElementById("timeline-summary");
    const durBadge = document.getElementById("timeline-duration-badge");
    clearNode(summary);
    const totalMs = chosen.reduce((sum, t) => sum + (t.duration_ms || 0), 0);
    durBadge.textContent = `Durasi aktual: ${(totalMs / 1000).toFixed(1)} detik (${chosen.length} klip)`;
    if (chosen.length === 0) {
      summary.appendChild(el("p", { className: "muted", textContent: "Belum ada take video terpilih. Buka Board → klik 'Siapkan render' pada tiap shot → setujui → klik 'Pilih Take'." }));
      return;
    }
    for (let i = 0; i < chosen.length; i++) {
      const t = chosen[i];
      summary.appendChild(
        el("div", { className: "card" }, [
          el("strong", { textContent: `${i + 1}. ${t.shotTitle} — Take #${t.take_no} (${t.output_kind})` }),
          el("div", { className: "muted tabular", textContent: `Durasi terukur: ${((t.duration_ms || 0) / 1000).toFixed(1)}d · ${t.width || "?"}×${t.height || "?"}` })
        ])
      );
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
    state.activeProjectId = e.target.value || null;
    if (state.currentView === "board") loadBoard();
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
      state.activeProjectId = created.project.id;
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
      document.getElementById("manual-import-panel").hidden = state.planningMode !== "manual";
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

  document.getElementById("form-story-brief").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      if (!state.activeProjectId) {
        const created = await api("/api/v1/projects", {
          method: "POST",
          body: { title: document.getElementById("brief-title").value.trim() || "Proyek Cerita", aspect: document.getElementById("brief-aspect").value }
        });
        state.activeProjectId = created.project.id;
        await refreshHealthAndProjects();
      }
      const briefRes = await api(`/api/v1/projects/${state.activeProjectId}/story-briefs`, {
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
      state.latestBrief = briefRes.brief;
      const provider = document.getElementById("creative-provider").value;
      const runRes = await api(`/api/v1/projects/${state.activeProjectId}/creative-runs/prepare`, {
        method: "POST",
        body: { brief_id: briefRes.brief.id, provider, execute_now: provider === "mock" || provider === "local" }
      });
      if (runRes.proposal) {
        state.latestProposal = runRes.proposal;
        renderProposalTabs();
        announce(`Proposal AI (${provider}) siap ditinjau (0 kredit Flow terpakai).`);
      } else if (runRes.requiresConsent && runRes.run) {
        state.pendingCreativeRun = runRes.run;
        const body = document.getElementById("dlg-cr-body");
        clearNode(body);
        body.appendChild(el("p", { textContent: `Provider: ${runRes.run.provider} · Model: ${runRes.run.model}` }));
        body.appendChild(el("p", { className: "tabular", textContent: `Batas token: input maks ${runRes.run.max_input_tokens}, output maks ${runRes.run.max_output_tokens}` }));
        const chk = document.getElementById("chk-cr-explicit");
        chk.checked = false;
        document.getElementById("btn-cr-submit").disabled = true;
        document.getElementById("dialog-creative-consent").showModal();
      }
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-import-json").addEventListener("click", async () => {
    try {
      if (!state.activeProjectId || !state.latestBrief) return showError("Buat brief proyek terlebih dahulu.");
      const raw = document.getElementById("manual-json-input").value;
      const res = await api(`/api/v1/projects/${state.activeProjectId}/story-proposals`, {
        method: "POST",
        body: { brief_id: state.latestBrief.id, origin: "manual", raw_json_text: raw }
      });
      state.latestProposal = res.proposal;
      renderProposalTabs();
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
        headers: { "idempotency-key": `ui-apply-${state.latestProposal.id}-${Date.now()}` },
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
      state.derivedFirstFrames[shot.id] = chain.derivedAsset.id;
      announce(`Frame terakhir diekstrak (${chain.derivedAsset.width}×${chain.derivedAsset.height} PNG). ${chain.audioCaveat}`);
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-export-mp4").addEventListener("click", async () => {
    if (!state.activeProjectId) return showError("Pilih proyek terlebih dahulu.");
    const chosen = collectSelectedVideoTakes();
    if (chosen.length === 0) return showError("Belum ada take video yang dirender. Render minimal 1 shot di tab Board.");
    try {
      announce("Menyusun timeline dan melakukan export MP4 lokal dengan FFmpeg...");
      const tlRes = await api(`/api/v1/projects/${state.activeProjectId}/timelines`, {
        method: "POST",
        body: { take_ids: chosen.map((t) => t.id), settings: { aspect: state.board?.project?.aspect || "16:9" } }
      });
      const preset = document.getElementById("export-preset").value;
      const capText = document.getElementById("export-caption").value.trim();
      const captions = capText ? [{ startMs: 0, endMs: Math.min(5000, tlRes.timeline.video_duration_ms), text: capText }] : [];
      const expRes = await api(`/api/v1/timelines/${tlRes.timeline.id}/export`, {
        method: "POST",
        body: { preset, fit: "contain", fps: 30, captions }
      });

      // Fetch playable MP4 using authenticated header into safe local Blob URL (no token in URL!)
      const videoRes = await fetch(`/api/v1/assets/${expRes.asset.id}/content`, { headers: { "x-flow-token": TOKEN } });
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
      await api(`/api/v1/render-plans/${plan.id}/approve`, {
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
      announce("Render mock selesai dan take baru tersedia.");
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-refresh-queue").addEventListener("click", loadQueue);
  document.getElementById("btn-fa-cancel").addEventListener("click", () => {
    document.getElementById("dialog-flow-agent-consent").close();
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

  document.getElementById("btn-refine-section").addEventListener("click", async () => {
    if (!state.activeProjectId || !state.latestBrief || !state.latestProposal) return;
    try {
      const locked = [...document.querySelectorAll("[data-lock-field]:checked")].map((i) => i.dataset.lockField);
      const tabToSection = { cerita: "story", karakter: "characters", set: "environments", storyboard: "storyboard", prompts: "production" };
      const section = tabToSection[state.activeStoryTab] || "storyboard";
      const instructions = document.getElementById("refine-instruction").value.trim() || "perjelas detail visual";
      const res = await api(`/api/v1/projects/${state.activeProjectId}/creative-runs/prepare`, {
        method: "POST",
        body: {
          brief_id: state.latestBrief.id,
          prior_proposal_id: state.latestProposal.id,
          section,
          locked_fields: locked,
          instructions,
          provider: "mock",
          execute_now: true
        }
      });
      if (res.proposal) {
        state.latestProposal = res.proposal;
        renderProposalTabs();
        announce(`Revisi #${res.proposal.revision} selesai (bagian ${section}; field terkunci dipertahankan).`);
      }
    } catch (err) {
      showError(err.message);
    }
  });

  document.getElementById("btn-copy-flow-prompt").addEventListener("click", async () => {
    const promptText = `Text-only planning prompt (DO NOT generate media): ${document.getElementById("brief-prompt").value.trim()}`;
    try {
      await navigator.clipboard.writeText(promptText);
      announce("Prompt teks untuk Flow disalin ke clipboard (tanpa panggilan jaringan).");
    } catch {
      document.getElementById("manual-import-panel").hidden = false;
      announce("Clipboard dibatasi browser; gunakan panel Tempel / Impor JSON di bawah.");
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
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const base64 = btoa(bin);
      await api(`/api/v1/projects/${state.activeProjectId}/assets`, {
        method: "POST",
        body: { filename: file.name, mime: file.type, content_base64: base64 }
      });
      e.target.value = "";
      await loadCharactersAndAssets();
      announce(`File '${file.name}' berhasil diunggah dan diverifikasi.`);
    } catch (err) {
      showError(`Gagal mengunggah media: ${err.message}`);
    }
  });

  document.getElementById("chk-cr-explicit").addEventListener("change", (e) => {
    document.getElementById("btn-cr-submit").disabled = !e.target.checked;
  });
  document.getElementById("btn-cr-cancel").addEventListener("click", () => {
    document.getElementById("dialog-creative-consent").close();
  });
  document.getElementById("btn-cr-submit").addEventListener("click", async () => {
    try {
      const run = state.pendingCreativeRun;
      const nonceRes = await api("/api/v1/ui-nonces", { method: "POST", body: { purpose: "creative_consent", entity_id: run.id } });
      const res = await api(`/api/v1/creative-runs/${run.id}/confirm`, {
        method: "POST",
        body: { request_hash: run.request_hash, confirm: true, consent_nonce: nonceRes.nonce }
      });
      document.getElementById("dialog-creative-consent").close();
      if (res.proposal) {
        state.latestProposal = res.proposal;
        renderProposalTabs();
        announce(`Proposal dari ${run.provider} selesai divalidasi (${res.proposal.status}).`);
      } else {
        showError(`Provider ${run.provider} berakhir pada status ${res.run?.state || "FAILED"}. Cek Log Diagnostik di Pengaturan.`);
      }
    } catch (err) {
      document.getElementById("dialog-creative-consent").close();
      showError(`Gagal menjalankan provider: ${err.message}`);
    }
  });

  refreshHealthAndProjects();
})();

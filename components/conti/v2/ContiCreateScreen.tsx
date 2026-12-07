"use client";

import { DocumentChoiceCancelled, useDocumentClientChoice } from "@/components/clients/DocumentClientChoice";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Clock3, FileSpreadsheet, FileUp, History, Plus, Sparkles, Trash2 } from "lucide-react";
import { type ContiDoctorInput, type GenerateContiInput, type HospitalSpaceRow, type HospitalStaffRow } from "@/lib/conti/generate";
import { buildCodeSceneTemplates, CONTI_DEPARTMENT_LIST, getSelectableContiCategories, getSurgeryTypeLabel } from "@/lib/conti/departmentTaxonomy";
import { contiDepartmentFor, contiIntakeSchema, contiStaffOptions, CONTI_PROFILE_OUTFITS, inferContiDoctorSurgeries, type ContiHomepageSource } from "@/lib/conti/homepageInput";
import { generateContiIntakeDraft } from "@/lib/conti/intakeDraft";
import ContiExcelPreview from "@/components/conti/v2/ContiExcelPreview";
import type { ContiExcelImport } from "@/lib/conti/excelColumns";
import ContiPreviousDrawer from "@/components/conti/v2/ContiPreviousDrawer";
import styles from "@/components/conti/v2/ContiV2.module.css";

interface ClientOption { id: string; name: string }

export interface ContiCreateScreenProps {
  surface?: "default" | "tablet" | "workspace";
  onGenerated: (runId: string, metadata?: { warnings?: string[]; spaceMatchStats?: { matched: number; total: number } }) => void;
  initialClientId?: string;
  workflowRunId?: string;
  resourceId?: string;
  onOpenExisting?: (runId: string) => void;
}

const emptyStaff = { siljang: false, jikwon: false, other: false };
const newDoctor = (id = crypto.randomUUID()): ContiDoctorInput => ({ id, name: "", field: "", surgeries: [], note: "", day: null });
const newShootDay = (id = crypto.randomUUID()) => ({ id, label: "", place: "" });

export default function ContiCreateScreen({ surface = "default", onGenerated, initialClientId, workflowRunId, resourceId, onOpenExisting }: ContiCreateScreenProps) {
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [hospitalId, setHospitalId] = useState(initialClientId ?? "");
  const [specialty, setSpecialty] = useState("");
  const [doctors, setDoctors] = useState<ContiDoctorInput[]>(() => [newDoctor("d1")]);
  const [hospitalName, setHospitalName] = useState("");
  const { requestDocumentSave, customerChoice } = useDocumentClientChoice();
  const [homepageUrl, setHomepageUrl] = useState("");
  const [homepageText, setHomepageText] = useState("");
  const [homepageBusy, setHomepageBusy] = useState(false);
  const [homepageError, setHomepageError] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [sourceInfo, setSourceInfo] = useState<ContiHomepageSource | null>(null);
  const [shootDays, setShootDays] = useState(() => [newShootDay("shoot-day-1")]);
  const [staff, setStaff] = useState<string[]>([]);
  const [staffDraft, setStaffDraft] = useState("");
  const [profileOutfits, setProfileOutfits] = useState<string[]>([]);
  const [selectedTreatments, setSelectedTreatments] = useState<string[]>([]);
  const [checked, setChecked] = useState<Record<string, string[]>>({});
  const [personalOptions, setPersonalOptions] = useState({ makeup: false, profile: false });
  const [extraItems, setExtraItems] = useState<string[]>([]);
  const [extraDraft, setExtraDraft] = useState("");
  const [hospitalSpaces, setHospitalSpaces] = useState<HospitalSpaceRow[]>([]);
  const [hospitalStaff, setHospitalStaff] = useState<HospitalStaffRow[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [sourceNotice, setSourceNotice] = useState("");
  const [previousOpen, setPreviousOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const excelInputRef = useRef<HTMLInputElement>(null);
  const [excelPreview, setExcelPreview] = useState<{ file: File; excel: ContiExcelImport } | null>(null);
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelError, setExcelError] = useState("");

  useEffect(() => {
    fetch("/api/clients").then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error ?? "병원 목록을 불러오지 못했습니다.");
      setClients((data.clients ?? []).map((client: { id: string; hospital_name?: string }) => ({ id: client.id, name: client.hospital_name || "(이름 없음)" })));
    }).catch((caught) => setSourceNotice(caught instanceof Error ? caught.message : "병원 목록을 불러오지 못했습니다."));
  }, []);

  useEffect(() => { if (initialClientId) setHospitalId(initialClientId); }, [initialClientId]);

  useEffect(() => {
    if (!hospitalId) { setHospitalSpaces([]); setHospitalStaff([]); return; }
    fetch(`/api/conti/hospital-profile?hospitalId=${encodeURIComponent(hospitalId)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) throw new Error(data.error ?? "병원 공간과 직원 정보를 불러오지 못했습니다.");
        setHospitalSpaces(data.spaces ?? []); setHospitalStaff(data.staff ?? []); setSourceNotice("");
      })
      .catch((caught) => setSourceNotice(caught instanceof Error ? caught.message : "병원 공간과 직원 정보를 불러오지 못했습니다."));
  }, [hospitalId]);

  const selectableCategories = useMemo(() => getSelectableContiCategories(specialty), [specialty]);
  const templates = useMemo(() => buildCodeSceneTemplates(specialty), [specialty]);
  const enteredDoctors = useMemo(() => doctors.filter((doctor) => doctor.name.trim()).map((doctor) => ({
    ...doctor, name: doctor.name.trim(), field: doctor.field?.trim(),
    surgeries: [...new Set([...inferContiDoctorSurgeries(specialty, doctor.field ?? ""), ...doctor.surgeries])],
  })), [doctors, specialty]);
  const input: GenerateContiInput = useMemo(() => ({
    specialty, doctorCount: enteredDoctors.length || 1, doctors: enteredDoctors, staffFlags: emptyStaff, otherStaffRole: "", harmony: false, personalOptions, checked, extraItems,
  }), [specialty, enteredDoctors, personalOptions, checked, extraItems]);
  const intake = useMemo(() => ({ sourceInfo, shootDays, staff, profileOutfits: personalOptions.profile ? profileOutfits : [], selectedTreatments }), [sourceInfo, shootDays, staff, personalOptions.profile, profileOutfits, selectedTreatments]);
  const draft = useMemo(() => {
    const parsed = contiIntakeSchema.safeParse(intake);
    return specialty && parsed.success ? generateContiIntakeDraft(input, { templates, hospitalSpaces, hospitalStaff }, parsed.data) : null;
  }, [specialty, input, templates, hospitalSpaces, hospitalStaff, intake]);
  const totalMinutes = draft?.scenes.reduce((sum, scene) => sum + (scene.minutes ?? 0), 0) ?? 0;

  function selectDepartment(value: string) {
    setSpecialty(value);
    setChecked({});
  }

  function updateDoctor(id: string, patch: Partial<ContiDoctorInput>) {
    setDoctors((rows) => rows.map((doctor) => doctor.id === id ? { ...doctor, ...patch } : doctor));
  }

  async function readHomepage(fromText = false) {
    const content = fromText ? homepageText.trim() : homepageUrl.trim();
    if (!content || homepageBusy) return;
    setHomepageBusy(true);
    setHomepageError("");
    try {
      const response = await fetch("/api/conti/homepage", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fromText ? { text: content } : { url: content }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "홈페이지를 읽지 못했습니다. PDF/이미지 불러오기 또는 텍스트 붙여넣기를 사용하세요.");
      const source = data.source as ContiHomepageSource;
      setSourceInfo(source);
      if (source.hospitalName) setHospitalName(source.hospitalName);
      const department = contiDepartmentFor(source.specialty) || contiDepartmentFor(source.hospitalName);
      if (department) {
        setSpecialty(department);
        const basic = getSelectableContiCategories(department).filter((category) =>
          department !== "ophthalmology" || !source.treatments.length || ["manager-consult", "group-surgery"].includes(category.id),
        );
        setChecked(Object.fromEntries(basic.map((category) => [category.id, []])));
      }
      if (source.doctors.length) {
        setDoctors(source.doctors.map(({ name, field }) => ({ ...newDoctor(), name, field })));
        setPersonalOptions({ makeup: true, profile: true });
      }
      setSelectedTreatments(source.treatments.map(({ category }) => category));
      setPasteOpen(false);
    } catch (caught) {
      setHomepageError(caught instanceof Error ? caught.message : "병원 정보를 읽지 못했습니다.");
      setPasteOpen(true);
    } finally { setHomepageBusy(false); }
  }

  function toggleStaff(role: string) {
    setStaff((items) => items.includes(role) ? items.filter((item) => item !== role) : [...items, role]);
  }

  function addStaff() {
    const entry = staffDraft.trim();
    if (!entry) return;
    setStaff((items) => items.includes(entry) ? items : [...items, entry]);
    setStaffDraft("");
  }

  function toggleCategory(categoryId: string) {
    setChecked((previous) => {
      const next = { ...previous };
      if (Object.hasOwn(next, categoryId)) delete next[categoryId];
      else next[categoryId] = [];
      return next;
    });
  }

  function toggleCategoryDetail(categoryId: string, detail: string) {
    setChecked((previous) => {
      const current = previous[categoryId] ?? [];
      return {
        ...previous,
        [categoryId]: current.includes(detail) ? current.filter((item) => item !== detail) : [...current, detail],
      };
    });
  }

  function addExtraItem() {
    const value = extraDraft.trim();
    if (!value || extraItems.includes(value)) return;
    setExtraItems((previous) => [...previous, value]);
    setExtraDraft("");
  }

  async function handleGenerate() {
    setSubmitting(true); setError("");
    try {
      const { data } = await requestDocumentSave("/api/conti/runs", hospitalName, (chosen) => ({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hospitalId: chosen || hospitalId || null, hospitalName, workflowRunId, resourceId, ...input, intake }),
      }));
      if (!data.ok) throw new Error(data.error ?? "생성 실패");
      onGenerated(data.run.id, { warnings: data.warnings ?? [], spaceMatchStats: data.spaceMatchStats });
    } catch (caught) { if (!(caught instanceof DocumentChoiceCancelled)) setError(caught instanceof Error ? caught.message : "생성 실패"); }
    finally { setSubmitting(false); }
  }

  async function handleImport(file: File | undefined) {
    if (!file) return;
    if (file.size > 4.4 * 1024 * 1024) { setError("파일은 4.4MB 이하로 준비해 주세요."); return; }
    setImporting(true); setError("");
    try {
      const formData = new FormData(); formData.append("file", file);
      const parsedResponse = await fetch("/api/conti/parse-pdf", { method: "POST", body: formData });
      const parsed = await parsedResponse.json().catch(() => ({}));
      if (!parsedResponse.ok || !parsed.ok) throw new Error(parsed.error ?? "파일을 인식하지 못했습니다.");
      const title = file.name.replace(/\.(pdf|jpe?g|png|gif|webp)$/i, "");
      const name = hospitalName || clients.find((client) => client.id === hospitalId)?.name || "";
      const { response: importResponse, data: imported } = await requestDocumentSave("/api/conti/runs/import", name, (chosen) => ({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hospitalId: chosen || hospitalId || null, hospitalName: name, workflowRunId, title, conti: parsed.conti ?? [], checklist: parsed.checklist ?? [], schedule: parsed.schedule ?? [] }),
      }));
      if (!importResponse.ok || !imported.ok || !imported.run?.id) throw new Error(imported.error ?? "가져온 콘티를 저장하지 못했습니다.");
      onGenerated(imported.run.id);
    } catch (caught) { if (!(caught instanceof DocumentChoiceCancelled)) setError(caught instanceof Error ? caught.message : "콘티 가져오기에 실패했습니다."); }
    finally { setImporting(false); if (importInputRef.current) importInputRef.current.value = ""; }
  }

  async function importExcel(file: File, preview: boolean) {
    if (file.size > 4.4 * 1024 * 1024) { setError("파일은 4.4MB 이하로 준비해 주세요."); return; }
    setExcelBusy(true);
    setError("");
    setExcelError("");
    try {
      const name = excelPreview?.excel.hospitalName || hospitalName;
      const { response, data } = await requestDocumentSave("/api/conti/runs/import-excel", name, (chosen) => {
        const form = new FormData();
        form.set("file", file);
        if (preview) form.set("preview", "1");
        if (chosen || hospitalId) form.set("hospitalId", chosen || hospitalId);
        if (workflowRunId) form.set("workflowRunId", workflowRunId);
        return { method: "POST", body: form };
      });
      if (!response.ok || !data.ok) throw new Error(data.error ?? "엑셀 콘티를 가져오지 못했습니다.");
      if (preview) setExcelPreview({ file, excel: data.excel });
      else onGenerated(data.run.id);
    } catch (caught) {
      if (caught instanceof DocumentChoiceCancelled) return;
      const message = caught instanceof Error ? caught.message : "엑셀 콘티를 가져오지 못했습니다.";
      if (preview) setError(message);
      else setExcelError(message);
    } finally {
      setExcelBusy(false);
      if (excelInputRef.current) excelInputRef.current.value = "";
    }
  }

  const hospitalSelect = <select aria-label="병원 선택" name="conti-hospital" value={hospitalId} onChange={(event) => setHospitalId(event.target.value)} className={styles.control}><option value="">병원 연결 없이 만들기</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select>;
  const excelButton = <button type="button" className={styles.previousButton} disabled={excelBusy || importing} onClick={() => excelInputRef.current?.click()}><FileSpreadsheet aria-hidden="true" size={14} />{excelBusy && !excelPreview ? "엑셀 인식 중…" : "엑셀 불러오기"}</button>;

  const selectedCategories = Object.keys(checked).length + selectedTreatments.length;
  const selectedDetails = Object.values(checked).reduce((sum, items) => sum + items.length, 0);
  const canGenerate = Boolean(specialty && draft) && enteredDoctors.length > 0 && !submitting && !homepageBusy;

  return (
    <div className={styles.createLayout} data-conti-surface={surface}>
      {customerChoice}
      <input ref={excelInputRef} hidden type="file" aria-label="엑셀 파일 선택" accept=".xlsx,.xls,.csv" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void importExcel(file, true);
      }} />
      {excelPreview ? <ContiExcelPreview
        filename={excelPreview.file.name} excel={excelPreview.excel} hospitalSelect={hospitalSelect} saving={excelBusy} error={excelError}
        onClose={() => setExcelPreview(null)} onCreate={() => void importExcel(excelPreview.file, false)}
      /> : null}
      <div className={styles.formShell}>
        <main className={styles.formPanel}>
          {surface === "workspace" ? <div className={styles.workspaceCreateTools} aria-label="콘티 불러오기 도구">
            <button type="button" onClick={() => setPreviousOpen(true)} className={styles.previousButton}><History aria-hidden="true" size={14} />이전 콘티 보기</button>
            <button type="button" disabled={importing || excelBusy} onClick={() => importInputRef.current?.click()} className={styles.previousButton}><FileUp aria-hidden="true" size={14} />{importing ? "파일 인식 중…" : "PDF / 이미지 불러오기"}</button>
            {excelButton}
            <input ref={importInputRef} hidden type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => void handleImport(event.target.files?.[0])} />
          </div> : <header className={styles.formHero}>
            <div>
              <span className={styles.eyebrow}>AI 콘티 자동 생성</span>
              <h2>필요한 촬영 장면만<br />선택해 주세요.</h2>
              <p>진료과와 참여 인원, 촬영 항목을 고르면 현장에서 바로 사용할 수 있는 순서로 자동 구성합니다.</p>
            </div>
            {surface !== "tablet" ? <div className={styles.heroActions}>
              <button type="button" onClick={() => setPreviousOpen(true)} className={styles.previousButton}><History aria-hidden="true" size={14} />이전 콘티 보기</button>
              <button type="button" disabled={importing || excelBusy} onClick={() => importInputRef.current?.click()} className={styles.previousButton}><FileUp aria-hidden="true" size={14} />{importing ? "파일 인식 중…" : "PDF / 이미지 불러오기"}</button>
            {excelButton}
              <input ref={importInputRef} hidden type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => void handleImport(event.target.files?.[0])} />
              <div className={styles.heroMark}><Camera aria-hidden="true" size={27} strokeWidth={1.5} /></div>
            </div> : null}
          </header>}

          {surface === "tablet" ? <div className={styles.tabletUtilityBar} aria-label="콘티 도구">
            <button type="button" onClick={() => setPreviousOpen(true)}><History aria-hidden="true" size={15} />이전 콘티 보기</button>
            <button type="button" disabled={importing || excelBusy} onClick={() => importInputRef.current?.click()}><FileUp aria-hidden="true" size={15} />{importing ? "파일 인식 중…" : "PDF / 이미지 불러오기"}</button>
            {excelButton}
            <button type="button" className={styles.tabletCameraButton} aria-label="카메라로 콘티 불러오기" onClick={() => importInputRef.current?.click()}><Camera aria-hidden="true" size={17} /></button>
            <input ref={importInputRef} hidden type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => void handleImport(event.target.files?.[0])} />
          </div> : null}

          <div className={styles.formBody}>
            <Field step="1" label="홈페이지 주소" optional>
              <div className={styles.homepageReadRow}>
                <input aria-label="홈페이지 주소" type="text" inputMode="url" value={homepageUrl} maxLength={500} onChange={(event) => setHomepageUrl(event.target.value)} className={styles.control} placeholder="oneye.co.kr" onKeyDown={(event) => { if (event.key === "Enter") void readHomepage(); }} />
                <button type="button" className={styles.secondaryAction} disabled={!homepageUrl.trim() || homepageBusy} onClick={() => void readHomepage()}>{homepageBusy ? "읽는 중…" : "읽기"}</button>
              </div>
              {homepageError ? <p className={styles.error} role="alert">{homepageError}</p> : null}
              <details open={pasteOpen} onToggle={(event) => setPasteOpen(event.currentTarget.open)} className={styles.intakeDetails}>
                <summary>텍스트 붙여넣기</summary>
                <textarea aria-label="병원 소개 텍스트" value={homepageText} maxLength={61000} onChange={(event) => setHomepageText(event.target.value)} placeholder="병원 소개, 의료진, 장비 또는 진료항목을 붙여넣으세요." className={styles.control} />
                <button type="button" className={styles.secondaryAction} disabled={!homepageText.trim() || homepageBusy} onClick={() => void readHomepage(true)}>{homepageBusy ? "읽는 중…" : "텍스트 읽기"}</button>
              </details>
              <div className={styles.intakeHospitalRow}>
                <label>병원명<input aria-label="병원명" value={hospitalName} maxLength={160} onChange={(event) => setHospitalName(event.target.value)} className={styles.control} placeholder="병원명" /></label>
                <label>진료과<select aria-label="진료과 선택" name="conti-specialty" value={specialty} onChange={(event) => selectDepartment(event.target.value)} className={styles.control}><option value="">진료과 선택</option>{CONTI_DEPARTMENT_LIST.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
              </div>
              <label className={styles.intakeLinkedHospital}>고객관리 병원 연결 {hospitalSelect}</label>
              {sourceInfo ? <details className={styles.intakeDetails}>
                <summary>장비 {sourceInfo.equipment.length}개 · 공간 {sourceInfo.spaces.length}곳</summary>
                <div className={styles.intakeFacts}>
                  <ul aria-label="장비">{sourceInfo.equipment.map((item, index) => <li key={index}>{item.name}{item.purpose ? ` · ${item.purpose}` : ""}</li>)}</ul>
                  <ul aria-label="공간">{sourceInfo.spaces.map((item, index) => <li key={index}>{[item.floor, item.name].filter(Boolean).join(" ")}</li>)}</ul>
                </div>
              </details> : null}
            </Field>

            <Field step="2" label="촬영일">
              <div className={styles.intakeStack}>{shootDays.map((day, index) => <div className={styles.intakePair} key={day.id}>
                <input aria-label={`촬영일 ${index + 1}`} value={day.label} maxLength={160} placeholder="예: 2026-12-30 또는 1월 미정" className={styles.control} onChange={(event) => setShootDays((rows) => rows.map((item) => item.id === day.id ? { ...item, label: event.target.value } : item))} />
                <input aria-label={`촬영 장소 ${index + 1}`} value={day.place} maxLength={160} placeholder="예: 병원 또는 압구정 스튜디오" className={styles.control} onChange={(event) => setShootDays((rows) => rows.map((item) => item.id === day.id ? { ...item, place: event.target.value } : item))} />
                <button type="button" className={styles.iconButton} disabled={shootDays.length === 1} aria-label={`촬영일 ${index + 1} 삭제`} onClick={() => setShootDays((rows) => rows.filter(({ id }) => id !== day.id))}><Trash2 size={14} /></button>
              </div>)}</div>
              <button type="button" className={styles.secondaryAction} disabled={shootDays.length >= 30} onClick={() => setShootDays((rows) => [...rows, newShootDay()])}><Plus size={14} /> 촬영일 추가</button>
            </Field>

            <Field step="3" label="직원 구성" optional>
              <div className={styles.choiceRow}>{[...new Set([...contiStaffOptions(specialty), ...staff])].map((role) => <label className={styles.choice} key={role}>
                <input type="checkbox" checked={staff.includes(role)} onChange={() => toggleStaff(role)} /><span>{role}</span>
              </label>)}</div>
              <div className={styles.homepageReadRow}><input aria-label="직원 직접 추가" maxLength={90} value={staffDraft} onChange={(event) => setStaffDraft(event.target.value)} placeholder="직접 추가" className={styles.control} onKeyDown={(event) => { if (event.key === "Enter") addStaff(); }} /><button type="button" className={styles.secondaryAction} disabled={!staffDraft.trim() || staff.length >= 30} onClick={addStaff}>직원 추가</button></div>
            </Field>
            <Field step="4" label="의료진 개인 촬영" optional>
              <div className={styles.choiceRow}>
                <label className={styles.choice}>
                  <input type="checkbox" checked={personalOptions.makeup} onChange={(event) => setPersonalOptions((value) => ({ ...value, makeup: event.target.checked }))} />
                  <span>헤어메이크업 · 준비</span>
                </label>
                <label className={styles.choice}>
                  <input type="checkbox" checked={personalOptions.profile} onChange={(event) => setPersonalOptions((value) => ({ ...value, profile: event.target.checked }))} />
                  <span>의료진 프로필</span>
                </label>
              </div>
              {personalOptions.profile ? <div className={styles.intakeOutfits}>
                <strong>프로필 복장</strong><div className={styles.choiceRow}>{CONTI_PROFILE_OUTFITS.map((outfit) => <label key={outfit} className={styles.choice}>
                  <input type="checkbox" checked={profileOutfits.includes(outfit)} onChange={() => setProfileOutfits((values) => values.includes(outfit) ? values.filter((value) => value !== outfit) : [...values, outfit])} /><span>{outfit}</span>
                </label>)}</div>
              </div> : null}
              <span className={styles.hint}>필요한 촬영만 선택하세요. 진료 연출과 수술 연출은 기본으로 들어갑니다.</span>
            </Field>

            <Field step="5" label="의료진">
              <div className={styles.intakeStack}>{doctors.map((doctor, index) => <article className={styles.intakeDoctor} key={doctor.id}>
                <div className={styles.intakePair}>
                  <input aria-label={`의료진 ${index + 1} 이름`} value={doctor.name} onChange={(event) => updateDoctor(doctor.id, { name: event.target.value })} placeholder="이름" className={styles.control} />
                  <input aria-label={`의료진 ${index + 1} 전공`} value={doctor.field ?? ""} onChange={(event) => updateDoctor(doctor.id, { field: event.target.value })} placeholder="전공·전문 진료" className={styles.control} />
                  <button type="button" className={styles.iconButton} disabled={doctors.length === 1} onClick={() => setDoctors((rows) => rows.filter((row) => row.id !== doctor.id))} aria-label={`${doctor.name || `의료진 ${index + 1}`} 삭제`}><Trash2 size={14} /></button>
                </div>
                <details className={styles.intakeDetails}>
                  <summary>메모 · 수술 종류 추가</summary>
                  {doctor.field ? <small>전공에서 읽은 수술 · {inferContiDoctorSurgeries(specialty, doctor.field).map((value) => getSurgeryTypeLabel(specialty, value)).join(" · ") || "직접 추가"}</small> : null}
                  <input aria-label={`의료진 ${index + 1} 메모`} value={doctor.note} onChange={(event) => updateDoctor(doctor.id, { note: event.target.value })} placeholder="메모" className={styles.control} />
                  <form className={styles.homepageReadRow} onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const value = String(new FormData(form).get("surgery") ?? "").trim();
                    if (!value) return;
                    updateDoctor(doctor.id, { surgeries: [...new Set([...doctor.surgeries, `custom:${value}`])] });
                    form.reset();
                  }}><input aria-label={`의료진 ${index + 1} 추가 수술 종류`} name="surgery" className={styles.control} placeholder="수술 종류" maxLength={80} /><button type="submit" className={styles.secondaryAction}>추가</button></form>
                  {doctor.surgeries.map((surgery) => <button key={surgery} className={styles.secondaryAction} type="button" onClick={() => updateDoctor(doctor.id, { surgeries: doctor.surgeries.filter((item) => item !== surgery) })}>{getSurgeryTypeLabel(specialty, surgery)} 지우기</button>)}
                </details>
              </article>)}</div>
              <button type="button" className={styles.secondaryAction} onClick={() => setDoctors((rows) => [...rows, newDoctor()])} disabled={doctors.length >= 30}><Plus size={13} />의료진 추가</button>
            </Field>

            <Field step="6" label="촬영항목">
              {sourceInfo?.treatments.length ? <div className={styles.choiceRow} role="group" aria-label="홈페이지 진료항목">{sourceInfo.treatments.map(({ category }) => <label key={category} className={styles.choice}>
                <input type="checkbox" checked={selectedTreatments.includes(category)} onChange={() => setSelectedTreatments((values) => values.includes(category) ? values.filter((value) => value !== category) : [...values, category])} /><span>{category}</span>
              </label>)}</div> : null}
              {!specialty ? <span className={styles.hint}>진료과를 선택하면 촬영 가능한 항목이 표시됩니다.</span> : <div className={styles.categoryList}>{selectableCategories.map((category) => {
                const selected = Object.hasOwn(checked, category.id);
                return <div key={category.id} className={`${styles.category} ${selected ? styles.categorySelected : ""}`}>
                  <div className={styles.categoryHeader}>
                    <input id={`category-${category.id}`} className={styles.categoryToggle} type="checkbox" checked={selected} onChange={() => toggleCategory(category.id)} />
                    <label className={styles.categoryCheck} htmlFor={`category-${category.id}`}><Check aria-hidden="true" size={13} strokeWidth={2.2} /></label>
                    <button type="button" className={styles.categoryButton} aria-label={`${category.label} 선택`} onClick={() => toggleCategory(category.id)}>
                      <span>{category.label}</span>
                      <span className={styles.categoryMeta}>선택 가능</span>
                    </button>
                  </div>
                  {selected && category.details.length ? <div className={styles.categoryDetails} aria-label={`${category.label} 세부 촬영 항목`}>
                    {category.details.map((detail) => <label key={detail} className={styles.detailChoice}>
                      <input type="checkbox" checked={(checked[category.id] ?? []).includes(detail)} onChange={() => toggleCategoryDetail(category.id, detail)} />
                      <span>{detail}</span>
                    </label>)}
                  </div> : null}
                </div>;
              })}</div>}
            </Field>

            <Field step="7" label="기타 항목" optional>
              <div className={styles.extraRow}><input aria-label="기타 촬영 항목" name="conti-extra-item" autoComplete="off" value={extraDraft} onChange={(event) => setExtraDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addExtraItem(); } }} placeholder="예: 장비 단독컷, 건물 외관…" className={styles.control} /><button type="button" onClick={addExtraItem} className={styles.smallButton}><Plus aria-hidden="true" size={13} strokeWidth={1.8} />항목 추가</button></div>
              {extraItems.length ? <div className={styles.extraTags}>{extraItems.map((item) => <span key={item} className={styles.extraTag}>{item}<button type="button" onClick={() => setExtraItems((values) => values.filter((value) => value !== item))} aria-label={`${item} 삭제`}><Trash2 aria-hidden="true" size={10} strokeWidth={1.8} /></button></span>)}</div> : null}
            </Field>
          </div>

          {sourceNotice ? <p className={styles.sourceNotice} role="status">{sourceNotice} 병원 연결 없이 만들 수 있습니다.</p> : null}
          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          <footer className={styles.formFooter}>
            <span className={styles.selectionSummary}>의료진 {enteredDoctors.length}명 · 고정 장면 3개 · 선택 항목 {selectedCategories + Number(personalOptions.makeup) + Number(personalOptions.profile)}개 · 세부 {selectedDetails}개</span>
            <button type="button" disabled={!canGenerate} onClick={handleGenerate} className={styles.primaryButton}>{submitting ? "콘티 생성 중…" : "콘티 자동 생성"}<span className={styles.primaryIcon}><Sparkles aria-hidden="true" size={15} strokeWidth={1.7} /></span></button>
          </footer>
        </main>
      </div>

      <div className={styles.previewShell}>
        <aside className={styles.previewPanel}>
          <div className={styles.previewHead}>
            <div className={styles.previewTitle}><div><span className={styles.eyebrow}>실시간 미리보기</span><h3>예상 촬영 순서</h3></div><span className={styles.liveBadge}>자동 구성</span></div>
            <div className={styles.previewStats}><div><strong>{draft?.scenes.length ?? 0}</strong><span>장면</span></div><div><strong>{totalMinutes}</strong><span>예상 시간(분)</span></div></div>
          </div>
          {draft?.scenes.length ? <div className={styles.sceneList}>{draft.scenes.map((scene, index) => <div key={scene.id} className={styles.sceneRow}><span className={styles.sceneNumber}>{index + 1}</span><div className={styles.sceneInfo}><strong>{scene.name}</strong><span>{scene.spaceText}{scene.procedures.length ? ` · ${scene.procedures.join(", ")}` : ""}</span></div><span className={styles.sceneTime}><Clock3 aria-hidden="true" size={11} strokeWidth={1.6} /> {scene.minutes}분</span></div>)}</div> : <div className={styles.emptyPreview}>촬영항목을 선택하면<br />장면 순서와 예상 시간이 여기에 나타납니다.</div>}
        </aside>
      </div>
      <ContiPreviousDrawer open={previousOpen} onClose={() => setPreviousOpen(false)} onOpen={(runId) => { setPreviousOpen(false); (onOpenExisting ?? onGenerated)(runId); }} />
    </div>
  );
}

function Field({ step, label, optional, children }: { step: string; label: string; optional?: boolean; children: React.ReactNode }) { return <section className={styles.fieldSection}><div className={styles.fieldHeading}><span className={styles.stepNumber}>{step}</span><div><span className={styles.fieldLabel}>{label}</span>{optional ? <span className={styles.optional}>선택 사항</span> : null}</div></div><div className={styles.fieldContent}>{children}</div></section>; }

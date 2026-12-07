"use client";

import { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Table2, LayoutGrid, Pencil } from "lucide-react";
import ContiSceneCard from "@/components/conti/ContiSceneCard";
import type { ContiGroupRow } from "@/components/conti/v2/types";
import type { HospitalSceneController } from "@/components/conti/v2/useHospitalScenes";
import { CONTI_GROUP_COLORS } from "@/lib/conti/departmentTaxonomy";
import { parsePreparationText } from "@/lib/conti/deriveChecklist";
import { mediaLabel } from "@/lib/conti/exportModel";
import { sharedMinutesLabel } from "@/lib/conti/excelColumns";
import { HOSPITAL_SCENE_FIELDS, type HospitalScene, type HospitalSceneFields } from "@/lib/conti/hospitalSceneFields";
import styles from "@/components/conti/v2/ContiV2.module.css";

export default function ContiHospitalScenes({ controller, groups, legacyShootingTimes }: {
  controller: HospitalSceneController;
  groups: ContiGroupRow[];
  legacyShootingTimes: Record<string, string>;
}) {
  const [view, setView] = useState<"table" | "cards">("table");
  const [focusRow, setFocusRow] = useState("");
  const tableId = useId();
  const groupById = useMemo(() => new Map(groups.map((group, index) => [
    group.id, { name: group.name, color: group.color || CONTI_GROUP_COLORS[index % CONTI_GROUP_COLORS.length] },
  ])), [groups]);
  const titleFor = (scene: HospitalScene, index: number) => scene.scene_code || `S${index + 1}`;
  const busy = controller.status === "saving";
  const fixedTime = (scene: HospitalScene) => scene.fixed_time_text ?? legacyShootingTimes[scene.id] ?? "";

  function openEditableRow(sceneId: string) {
    setFocusRow(sceneId);
    setView("table");
  }

  return <section className={styles.hospitalShareContent} aria-label="장면 편집">
    <div className={styles.hospitalSceneToolbar}>
      <div role="group" aria-label="콘티 보기 방식">
        <button type="button" className={styles.secondaryAction} aria-pressed={view === "table"} onClick={() => setView("table")}><Table2 size={15} />표 보기</button>
        <button type="button" className={styles.secondaryAction} aria-pressed={view === "cards"} onClick={() => setView("cards")}><LayoutGrid size={15} />현장 카드</button>
      </div>
      <button type="button" className={styles.secondaryAction} disabled={busy} onClick={() => { setView("table"); void controller.add(); }}><Plus size={15} />장면 추가</button>
    </div>

    {view === "table" ? <div className={styles.hospitalSceneViewport} role="region" tabIndex={0} aria-label="콘티 편집 표">
      <table className={styles.hospitalSceneTable} id={tableId}>
        <thead><tr>
          <th scope="col">No</th><th scope="col">구분</th>
          {HOSPITAL_SCENE_FIELDS.slice(0, 3).map((column) => <th key={column.field} scope="col">{column.label}</th>)}
          <th scope="col">사진/영상</th>
          {HOSPITAL_SCENE_FIELDS.slice(3).map((column) => <th key={column.field} scope="col">{column.label}</th>)}
          <th scope="col">장면 관리</th>
        </tr></thead>
        <tbody>
          {controller.scenes.map((scene, index) => {
            const group = groupById.get(scene.group_id ?? "");
            const code = titleFor(scene, index);
            const cell = (column: (typeof HOSPITAL_SCENE_FIELDS)[number]) => <HospitalSceneCell
              key={column.field} scene={scene} column={column} code={code} fixedTime={fixedTime(scene)}
              autoFocus={focusRow === scene.id && column.field === "name"}
              onChange={(fields) => controller.change(scene.id, fields)}
            />;
            return <tr key={scene.id}>
              <td>{code}</td>
              <td><span className={styles.hospitalGroupName} style={{ borderInlineStartColor: group?.color }}>{group?.name || "미지정"}</span></td>
              {HOSPITAL_SCENE_FIELDS.slice(0, 3).map(cell)}
              <td>{mediaLabel(scene.media)}</td>
              {HOSPITAL_SCENE_FIELDS.slice(3).map(cell)}
              <td><div className={styles.hospitalSceneActions}>
                <button type="button" className={styles.secondaryAction} disabled={busy || index === 0} aria-label={`${code} 위로 이동`} onClick={() => void controller.move(scene.id, -1)}><ArrowUp size={14} /></button>
                <button type="button" className={styles.secondaryAction} disabled={busy || index === controller.scenes.length - 1} aria-label={`${code} 아래로 이동`} onClick={() => void controller.move(scene.id, 1)}><ArrowDown size={14} /></button>
                {scene.delete_requested ? <small className={styles.hospitalEditBadge}>삭제 요청됨</small>
                  : <button type="button" className={styles.secondaryAction} disabled={busy} aria-label={`${code} 삭제 요청`} onClick={() => void controller.requestDeletion(scene.id)}>삭제 요청</button>}
              </div></td>
            </tr>;
          })}
          {!controller.scenes.length ? <tr><td colSpan={13}>장면 추가를 눌러 첫 장면을 입력해 주세요.</td></tr> : null}
        </tbody>
      </table>
    </div> : <div className={styles.hospitalCardGrid}>
      {controller.scenes.map((scene, index) => {
        const group = groupById.get(scene.group_id ?? "");
        const color = group?.color || CONTI_GROUP_COLORS[0];
        return <article key={scene.id}>
          <ContiSceneCard
            index={index + 1} category={scene.name || "이름 없는 장면"} keyword={group?.name}
            duration={fixedTime(scene) || (scene.minutes != null ? `${scene.minutes}분` : scene.minutesWith ? sharedMinutesLabel(scene.minutesWith) : undefined)}
            description={scene.description} location={scene.space_text} personnel={scene.people_text}
            patientRole={scene.patient_role_text} media={mediaLabel(scene.media)}
            preparationItems={parsePreparationText(scene.preparation_text)}
            color={{ bg: `${color}18`, text: color }} completed={scene.completed}
            headerRight={<button type="button" className={styles.iconButton} aria-label={`${titleFor(scene, index)} 표에서 수정`} onClick={() => openEditableRow(scene.id)}><Pencil size={15} /></button>}
          />
          {scene.note || scene.delete_requested ? <div className={styles.hospitalCardNote}>
            {scene.note ? <p>{scene.note}</p> : null}
            {scene.delete_requested ? <small className={styles.hospitalEditBadge}>삭제 요청됨</small> : null}
          </div> : null}
        </article>;
      })}
      {!controller.scenes.length ? <p>장면 추가를 눌러 첫 장면을 입력해 주세요.</p> : null}
    </div>}
  </section>;
}

function HospitalSceneCell({ scene, column, code, fixedTime, autoFocus, onChange }: {
  scene: HospitalScene;
  column: (typeof HOSPITAL_SCENE_FIELDS)[number];
  code: string;
  fixedTime: string;
  autoFocus: boolean;
  onChange: (fields: HospitalSceneFields) => void;
}) {
  const label = `${code} ${column.label}`;
  if (column.field === "minutes") {
    return <td><input
      aria-label={label} type="number" min={0} max={2147483647} step={1} value={scene.minutes ?? ""}
      onChange={(event) => {
        const value = event.target.value;
        if (event.target.validity.badInput) return;
        if (value === "") onChange({ minutes: null });
        else if (event.target.validity.valid) onChange({ minutes: Number(value) });
      }}
    />{scene.minutes == null && scene.minutesWith ? <small>{sharedMinutesLabel(scene.minutesWith)}</small> : null}</td>;
  }
  const field = column.field;
  const value = (field === "fixed_time_text" ? fixedTime : scene[field]) ?? "";
  const shared = { "aria-label": label, value, maxLength: column.limit, autoFocus, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ [field]: event.target.value }) };
  return <td>{"multiline" in column || field === "fixed_time_text" ? <textarea {...shared} rows={Math.min(5, Math.max(2, value.split("\n").length))} /> : <input {...shared} />}</td>;
}

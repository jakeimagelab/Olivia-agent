"use client";

import { formatRelativeTime } from "@/lib/person-select/format";
import { useMacStudioCheck } from "@/lib/remote-jobs/useMacStudioCheck";
import { isSelfCheckProblem, type SelfCheckReport } from "@/lib/system-status/selfCheckReport";
import ui from "./MobileUi.module.css";

/** PC 상태 패널과 같은 점검 결과. 문제가 있는 줄만 빨간색으로, 이유와 할 일을 함께 보여준다. */
export default function MobileSelfCheck({ report }: { report: SelfCheckReport }) {
  const { check, reconnect, recheck, reconnectNas } = useMacStudioCheck();
  return <section className={ui.section} aria-label="맥스튜디오 점검">
    <div className={ui.rows}>{report.items.map((item) => {
      const bad = isSelfCheckProblem(item);
      const nas = item.id === "nas";
      return <div key={item.id} className={ui.checkRow} data-tone={bad ? "bad" : item.level}>
        <i className={ui.dot} data-tone={bad ? "bad" : item.level} />
        <div className={ui.checkHead}>{item.label}<span>{item.state}</span></div>
        {item.reason ? <p>{item.reason}</p> : null}
        {item.todo ? <p>{item.todo}</p> : null}
        {nas && report.nas.connected === false ? <button type="button" className={ui.button} disabled={report.nas.reconnecting || reconnect.phase === "running"} onClick={() => void reconnectNas()}>다시 연결</button> : null}
        {nas && reconnect.phase !== "idle" ? <p role="status">{reconnect.text}</p> : null}
      </div>;
    })}</div>
    <div className={ui.checkFoot}>
      <span role="status" data-failed={check.phase === "failed" || undefined}>{check.phase !== "idle" ? check.text : report.checkedAt ? `맥스튜디오 점검 · ${formatRelativeTime(report.checkedAt)}` : "맥스튜디오 점검 결과가 아직 없어요"}</span>
      <button type="button" className={ui.button} disabled={check.phase === "running"} onClick={() => void recheck()}>다시 확인</button>
    </div>
  </section>;
}

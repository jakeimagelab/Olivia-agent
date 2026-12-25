"use client";

import { useMacStudioCheck } from "@/lib/remote-jobs/useMacStudioCheck";
import { isSelfCheckProblem, type SelfCheckReport } from "@/lib/system-status/selfCheckReport";
import { relativeStatusTime } from "./StatusPanelParts";
import styles from "./StatusPanelSelfCheck.module.css";

/** 맥스튜디오 자가 점검. 문제가 있는 줄만 빨간색으로, 이유와 할 일을 함께 보여준다. */
export function StatusPanelSelfCheck({ report }: { report: SelfCheckReport }) {
  const { check, reconnect, recheck, reconnectNas } = useMacStudioCheck();
  return <div className={styles.root}>
    <div className={styles.head}>
      <span title={report.checkedAt ? new Date(report.checkedAt).toLocaleString("ko-KR") : undefined}>
        {check.phase !== "idle" ? null : report.checkedAt ? `맥스튜디오 점검 · ${relativeStatusTime(report.checkedAt)}` : "맥스튜디오 점검 · 아직 없음"}
        {check.phase !== "idle" ? <b role="status" data-failed={check.phase === "failed" || undefined}>{check.text}</b> : null}
      </span>
      <button type="button" disabled={check.phase === "running"} onClick={() => void recheck()}>다시 확인</button>
    </div>
    {report.items.map((item) => {
      const nas = item.id === "nas";
      return <div key={item.id} className={styles.row} data-tone={isSelfCheckProblem(item) ? "bad" : item.level}>
        <i aria-hidden="true" />
        <span className={styles.text}>
          <strong>{item.label}<small>{item.state}</small></strong>
          {item.reason ? <span>{item.reason}</span> : null}
          {item.todo ? <span>{item.todo}</span> : null}
          {nas && reconnect.phase !== "idle" ? <span role="status" data-failed={reconnect.phase === "failed" || undefined}>{reconnect.text}</span> : null}
        </span>
        {nas && report.nas.connected === false ? <button type="button" disabled={report.nas.reconnecting || reconnect.phase === "running"} onClick={() => void reconnectNas()}>다시 연결</button> : null}
      </div>;
    })}
  </div>;
}

import css from "./PhotoDownload.module.css";

export default function KioskPhotoNotFound() {
  return <main className={css.page}>
    <div className={`${css.content} ${css.unavailable}`}>
      <h1>사진을 찾을 수 없습니다</h1>
      <footer className={css.powered} lang="en">Powered by JAKEIMAGELAB</footer>
    </div>
  </main>;
}

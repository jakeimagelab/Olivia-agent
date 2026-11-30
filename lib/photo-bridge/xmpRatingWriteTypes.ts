export type PhotoXmpRatingWritePayload = {
  remote_path: string;
  file_names: string[];
  rating: number;
};

export type PhotoXmpRatingWriteResult = {
  ok: true;
  status: "PHOTO_XMP_RATING_WRITE_COMPLETED";
  rating: number;
  foundCount: number;
  verifiedCount: number;
  sidecarFoundCount: number;
  sidecarVerifiedCount: number;
  missingFileNames: string[];
  mismatchedFileNames: string[];
};

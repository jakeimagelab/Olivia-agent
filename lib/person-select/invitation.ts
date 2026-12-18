export type PersonInvitation = {
  personId: string;
  displayName: string;
  loginName: string;
  pin: string;
  link: string;
  subject: string;
  message: string;
  instructions: string;
  version: string;
  mailAvailable: boolean;
};

export const INVITATION_MESSAGE_LIMIT = 1500;

// Accept a single mailbox, never a display name, group, or list of recipients.
export function isInvitationAddress(value: string) {
  const [local, domain, extra] = value.split("@");
  return value.length <= 254 && !!local && local.length <= 64 && !!domain && extra === undefined
    && /^[a-z0-9!#$%&'*+/=?^_{}|~-]+(?:\.[a-z0-9!#$%&'*+/=?^_{}|~-]+)*$/i.test(local)
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain);
}

export function invitationText(invitation: PersonInvitation, message: string) {
  return [
    message.trim(),
    `모바일 접속 링크\n${invitation.link}`,
    [
      "휴대폰에서 링크를 열고 아래 이름과 비밀번호를 입력한 뒤 ‘들어가기’를 눌러 주세요.",
      `로그인 이름 · ${invitation.loginName}`,
      `비밀번호(PIN) · ${invitation.pin}`,
    ].join("\n"),
    invitation.instructions,
    "개인 사진을 보호하기 위해 이 안내는 다른 분과 공유하지 말아 주세요.",
  ].join("\n\n");
}

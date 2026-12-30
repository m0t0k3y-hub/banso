import type { DomainType } from "../skills";

/**
 * 記録の取り扱いの同意文（docs/basic-design.md 6.3・6.6、docs/detailed-design.md 8章）。
 * 文面は仮のもの。確定したら（以後は変更のたびに）、変えた同意文の version を変える。
 * 版が変わると、旧版で同意した顧客には次回の認可時に再同意を求める。
 */
export interface Consent {
  version: string;
  title: string;
  items: readonly { title: string; text: string }[];
}

const PHOTO = {
  title: "写真",
  text: "写真は保存しません。あなたのAIが写真から読み取った内容だけを記録します。",
};
const REVIEW_AND_DELETION = {
  title: "確認と削除",
  text: "自分の記録は、いつでもAIに頼んで確認できます。退会すると、30日後に記録をすべて削除します。",
};

/** 体調を記録する業種 */
const HEALTH_CONSENT: Consent = {
  version: "draft-1",
  title: "健康情報の取り扱いについて",
  items: [
    {
      title: "利用の目的",
      text: "担当の事業者が、あなたに合った個別指導をするために使います。",
    },
    {
      title: "記録する情報",
      text: "食事・運動・学習・お手入れなどの日々の記録と、体調・ケガ・体重・肌の状態などの健康に関する情報です。あなたがAIに話した内容のうち、記録に必要なものを保存します。",
    },
    {
      title: "記録を見る人",
      text: "担当の事業者と、お店のオーナーが記録を見ます。",
    },
    PHOTO,
    {
      title: "医療について",
      text: "このサービスとAIは医療上の判断をしません。強い痛みなどがあるときは、医療機関を受診してください。",
    },
    REVIEW_AND_DELETION,
  ],
};

/** 体調を記録しない業種（決定37） */
const STUDY_CONSENT: Consent = {
  version: "study-draft-1",
  title: "学習記録の取り扱いについて",
  items: [
    {
      title: "利用の目的",
      text: "担当の講師が、あなたに合った指導をするために使います。",
    },
    {
      title: "記録する情報",
      text: "学習の内容・時間・覚えた単語数や、得意なこと・つまずいたことなど、学習に関する情報です。あなたがAIに話した内容のうち、記録に必要なものを保存します。",
    },
    {
      title: "記録を見る人",
      text: "担当の講師と、お店のオーナーが記録を見ます。",
    },
    PHOTO,
    {
      title: "体調について",
      text: "体調やケガなどの健康に関する情報は記録の対象ではなく、記録しないようAIに指示しています。このサービスとAIは医療上の判断をしません。",
    },
    REVIEW_AND_DELETION,
  ],
};

const CONSENTS: Record<DomainType, Consent> = {
  fitness: HEALTH_CONSENT,
  english: STUDY_CONSENT,
  beauty_esthetic: HEALTH_CONSENT,
};

export const consentOf = (domain: DomainType): Consent => CONSENTS[domain];

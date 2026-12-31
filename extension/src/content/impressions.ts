import { send, type Video } from "../api";

type Card = {
  video: Video;
  filtered: boolean;
  valid: () => boolean;
  timer?: number;
};

// One session per Home visit. Duplicate cards must qualify independently.
export class Impressions {
  private cards = new Map<Element, Card>();
  private observer?: IntersectionObserver;
  private sent = new Set<string>();
  constructor(
    private token: string,
    private session: string,
  ) {
    document.addEventListener("visibilitychange", this.restart);
    window.addEventListener("blur", this.stop);
    window.addEventListener("focus", this.restart);
    window.addEventListener("pagehide", this.stop);
    window.addEventListener("pageshow", this.restart);
    this.restart();
  }
  private stop = () => {
    this.observer?.disconnect();
    this.observer = undefined;
    for (const card of this.cards.values()) this.cancel(card);
  };
  private restart = () => {
    this.stop();
    if (!document.hasFocus() || document.hidden) return;
    this.observer = new IntersectionObserver(this.update, { threshold: 0.5 });
    for (const [node, card] of this.cards) this.watch(node, card);
  };
  private cancel(card: Card) {
    clearTimeout(card.timer);
    card.timer = undefined;
  }
  private record(node: Element, card: Card) {
    if (
      !document.hasFocus() ||
      document.hidden ||
      !node.isConnected ||
      !card.valid() ||
      this.cards.get(node) !== card
    )
      return;
    const kind = card.filtered ? "filtered" : "visible";
    const key = kind + ":" + card.video.videoId;
    if (this.sent.has(key)) return;
    this.sent.add(key);
    send({
      type: "OBSERVE",
      token: this.token,
      session: this.session,
      video: card.video,
      kind,
    })
      .then((ok) => {
        if (!ok) this.sent.delete(key);
      })
      .catch(() => this.sent.delete(key));
  }
  private update = (
    records: IntersectionObserverEntry[],
    observer: IntersectionObserver,
  ) => {
    if (observer !== this.observer) return;
    for (const entry of records) {
      const node = entry.target;
      const card = this.cards.get(node);
      if (!card || card.filtered) continue;
      this.cancel(card);
      if (
        entry.isIntersecting &&
        entry.intersectionRatio >= 0.5 &&
        entry.intersectionRect.width > 0 &&
        entry.intersectionRect.height > 0
      ) {
        const timer = window.setTimeout(() => {
          this.update(observer.takeRecords(), observer);
          if (card.timer === timer) this.record(node, card);
        }, 1000);
        card.timer = timer;
      }
    }
  };
  private watch(node: Element, card: Card) {
    if (!this.observer) return;
    if (card.filtered) this.record(node, card);
    else this.observer.observe(node);
  }
  track(node: Element, video: Video, filtered: boolean, valid: () => boolean) {
    const old = this.cards.get(node);
    if (old?.video === video && old.filtered === filtered) return;
    this.remove(node);
    const card = { video, filtered, valid };
    this.cards.set(node, card);
    this.watch(node, card);
  }
  remove(node: Element) {
    const card = this.cards.get(node);
    if (!card) return;
    this.cancel(card);
    this.cards.delete(node);
    this.observer?.unobserve(node);
  }
  dispose() {
    this.stop();
    this.cards.clear();
    document.removeEventListener("visibilitychange", this.restart);
    window.removeEventListener("blur", this.stop);
    window.removeEventListener("focus", this.restart);
    window.removeEventListener("pagehide", this.stop);
    window.removeEventListener("pageshow", this.restart);
  }
}

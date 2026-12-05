/**
 * Trend line drawn as a lightweight-charts series primitive.
 * Points are stored in raw unix time (bar open) + price, so a drawing survives
 * interval changes: each point snaps to the bar that contains its time.
 */
class TrendLineRenderer {
  constructor(p1, p2, color) {
    this.p1 = p1;
    this.p2 = p2;
    this.color = color;
  }

  draw(target) {
    if (!this.p1 || !this.p2) return;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      ctx.lineWidth = Math.max(1, Math.round(1.5 * hr));
      ctx.strokeStyle = this.color;
      ctx.beginPath();
      ctx.moveTo(this.p1.x * hr, this.p1.y * vr);
      ctx.lineTo(this.p2.x * hr, this.p2.y * vr);
      ctx.stroke();
      ctx.fillStyle = this.color;
      for (const p of [this.p1, this.p2]) {
        ctx.beginPath();
        ctx.arc(p.x * hr, p.y * vr, 3 * hr, 0, 2 * Math.PI);
        ctx.fill();
      }
      ctx.restore();
    });
  }
}

class TrendLinePaneView {
  constructor(source) {
    this.source = source;
    this.coords = [null, null];
  }

  update() {
    const { view, p1, p2 } = this.source;
    const series = view.priceSeries;
    const ts = view.chart.timeScale();
    this.coords = [p1, p2].map((p) => {
      const t = view.snapTime(p.time);
      if (t === null) return null;
      const x = ts.timeToCoordinate(t);
      const y = series.priceToCoordinate(p.price);
      return x === null || y === null ? null : { x, y };
    });
  }

  renderer() {
    return new TrendLineRenderer(this.coords[0], this.coords[1], this.source.color);
  }
}

export class TrendLine {
  /**
   * @param {import('./chart-view.js').ChartView} view
   * @param {{time:number, price:number}} p1
   * @param {{time:number, price:number}} p2
   */
  constructor(view, p1, p2, color = '#f5a623') {
    this.view = view;
    this.p1 = p1;
    this.p2 = p2;
    this.color = color;
    this.paneView = new TrendLinePaneView(this);
    this._requestUpdate = null;
  }

  attached({ requestUpdate }) {
    this._requestUpdate = requestUpdate;
  }

  detached() {
    this._requestUpdate = null;
  }

  requestUpdate() {
    this._requestUpdate?.();
  }

  updateAllViews() {
    this.paneView.update();
  }

  paneViews() {
    return [this.paneView];
  }
}

export const HASH = '#emergency';
export const Launch = () => <section>
  <h2>Emergency</h2>
  <p>Weather, nets, repeaters, simplex range and a radio plan to print, on one screen.</p>
  <button type="button" id="em-launch" onClick={() => { location.hash = HASH; }}>Open emergency view</button>
  <p className="dim">The first time, repeaters and range download about 20 MB of terrain. The terrain server (AWS) sees which area of about 15 km you are in.</p>
</section>;

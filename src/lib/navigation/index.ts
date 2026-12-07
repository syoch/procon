
/*交差する道路の名前をソートして比較する関数*/
function isSameCrossing(
  str1: string | null | undefined,
  str2: string | null | undefined,
): boolean {
  // どちらかが null や undefined、空文字なら単純比較
  if (!str1 || !str2) return str1 === str2;

  // カンマなどで複数の道路名が入っている場合を考慮し、
  // 分割してソート（五十音順に並び替え）してから比較する
  const sorted1 = str1.split(",").sort().join(",");
  const sorted2 = str2.split(",").sort().join(",");

  return sorted1 === sorted2;
}

export function calculateSteps(informationGraph: App.InformationGraph) {
  /*交差点数のカウントは，前回曲がった交差点から何個目の交差点かを示している。*/
  const aggregated = [];
  let accumDist = 0;
  let accumCross = 0;
  let isUTurn = 0; /*Uターン判定用*/
  let prev_name = "";
  let distFromPrevCross = 999;
  /* 直前の交差点の横断道路名。配列の添字 (i-2) に依存しないよう変数で持つ */
  let prevCrossingRoad = "";

  for (let i = 0; i < informationGraph.type.length; i++) {
    const type = informationGraph.type[i];
    const distance = informationGraph.distance[i];
    const name = informationGraph.tags[i - 1]?.name ?? "";
    const next_name = informationGraph.tags[i + 1]?.name ?? "";
    const crossingRoad = informationGraph.crossingRoadNames[i] ?? "";
    const prev_crossingRoad = prevCrossingRoad;
    const threshold = 21;
    let isCrossMinusDone = false;

    accumDist += distance;
    distFromPrevCross += distance;

    //走行距離(accumDist)がしきい値以上になったら、Uターン待ちを解除
    if (isUTurn === 1 && accumDist > threshold) {
      accumCross = 0;
      isUTurn = 0;
    }

    if (type === "start" || type === "segments") {
      continue;
    }

    /* Uターンキャンセル・中央分離帯右折の補正処理 */
    if (isUTurn === 1 && accumDist < threshold) {
      if (type === "right") {
        // 小さい道路（名前なし）で右折が2回続いた場合は、誤ったUターン判定を防ぐ
        if (next_name === "") {
          isUTurn = 0;
        }
      } else {
        // 右折の直後に「直進(straight)」が来た場合のみ相殺する
        if (type === "straight" && name !== "") {
          accumCross--;
          isCrossMinusDone = true; /*マイナスしたことを記録する*/
        }
        isUTurn = 0;
      }
    }

    /* 中央分離帯の交差点マイナス処理 */
    // 条件追加：上でまだマイナスされていない時(!isCrossMinusDone)だけ実行する
    if (distFromPrevCross < threshold && !isCrossMinusDone) {
      if (crossingRoad !== "" &&
        prev_crossingRoad !== "" &&
        isSameCrossing(crossingRoad, prev_crossingRoad) &&
        type !== "right") {
        accumCross--;
      }
    }
    /*普通の道路から中央分離帯のある道路で右折したとき*/
    if (distFromPrevCross < threshold &&
      type === "right" &&
      isUTurn === 0) {
      if (prev_crossingRoad !== "" && crossingRoad !== "") {
        accumCross--;
      }
    }

    // 直前の交差点の横断道路名を覚える (次の交差点の判定で prev_crossingRoad として使う)
    if (crossingRoad !== "") prevCrossingRoad = crossingRoad;

    if (type === "straight") {
      distFromPrevCross = 0;
      accumCross++;
    } else if (type === "right") {
      if (isUTurn === 0) {
        /*1回目の右折は通常と同じ判定*/
        if (Math.round(accumDist) > 0) {
          aggregated.push({
            type: "straight",
            distance: Math.round(accumDist),
            cross: accumCross,
            name: name,
            nextname: next_name,
          });

          if (informationGraph.distance[i + 1] < threshold &&
            (informationGraph.type[i + 2] === "straight" ||
              informationGraph.type[i + 2] === "segments")) {
            aggregated.push({
              type: type,
              distance: 0,
              cross: accumCross + 1,
              name: name,
              nextname: informationGraph.tags[i + 3]?.name ??
                "" /*中央分離帯がある可能性を考慮*/,
            });
          } else {
            aggregated.push({
              type: type,
              distance: 0,
              cross: accumCross + 1,
              name: name,
              nextname: informationGraph.tags[i + 1]?.name ?? "",
            });
          }
        } else if (Math.round(accumDist) === 0) {
          //0mだったとき
          aggregated.push({
            type: type,
            distance: 0,
            cross: accumCross + 1,
            name: name,
            nextname: next_name,
          });
        }
        accumDist = 0;
        accumCross = 0;
        distFromPrevCross = 0;
        isUTurn++;
        prev_name = informationGraph.tags[i - 1]?.name ?? "";
      } else if (isUTurn === 1) {
        /*同じ名前の交差点で2回右折かつ距離が短い場合はUターンと判定*/
        if (prev_name === next_name && accumDist < threshold) {
          /*前に入れた右折を削除*/
          const targetItem = aggregated[aggregated.length - 1];
          const uturn_crossCount: number = targetItem.cross;
          aggregated.pop();
          /*Uターンとして追加*/
          aggregated.push({
            type: "uturn",
            distance: 0,
            cross: uturn_crossCount,
            nextname: next_name,
          });
        } else {
          /*Uターンではない場合は通常の右折として追加*/
          if (Math.round(accumDist) > 0) {
            aggregated.push({
              type: "straight",
              distance: Math.round(accumDist),
              cross: accumCross,
              name: name,
              nextname: next_name,
            });
            aggregated.push({
              type: type,
              distance: 0,
              cross: accumCross + 1,
              name: name,
              nextname: next_name,
            });
          } else if (Math.round(accumDist) === 0) {
            //0mだったとき
            aggregated.push({
              type: type,
              distance: 0,
              cross: accumCross + 1,
              name: name,
              nextname: next_name,
            });
          }
        }
        accumDist = 0;
        accumCross = 0;
        isUTurn = 0;
        distFromPrevCross = 0;
      }
    } else if (type === "left" || type === "uturn") {
      // transientSplit が長さ0のエッジを拒否するため、現実の道路網データではここに到達しない。
      // 万が一到達した場合は意図的に無視する（UIに距離0の案内を出さないため）。
      if (Math.round(accumDist) > 0) {
        aggregated.push({
          type: "straight",
          distance: Math.round(accumDist),
          cross: accumCross,
          name: name,
          nextname: next_name,
        });

        aggregated.push({
          type: type,
          distance: 0,
          cross: accumCross + 1,
          name: name,
          nextname: next_name,
        });
      } else if (Math.round(accumDist) === 0) {
        //0mだったとき
        aggregated.push({
          type: type,
          distance: 0,
          cross: accumCross + 1,
          name: name,
          nextname: next_name,
        });
      }
      accumDist = 0;
      accumCross = 0;
      isUTurn = 0;
      distFromPrevCross = 0;
    } else if (i === informationGraph.type.length - 1) {
      if (accumDist > 0 || accumCross > 0) {
        aggregated.push({
          type: "finish",
          distance: Math.round(accumDist),
          cross: accumCross,
          name: name,
          nextname: next_name,
        });
      }
    }
  }
  return aggregated;
}
export function partYaml(body: string, planUid: string, base: string, index: number, total: number, declarations: number, delivery = 'test-yaml-delivery'): string {
  const format = 8;
  const envelope = JSON.stringify({ format, plan_uid: planUid, delivery, base, index, total, declarations });
  return body.replace(`format: ${format}\n`, `format: ${format}\npart: ${envelope}\n`) + `end_part: ${envelope}\n`;
}

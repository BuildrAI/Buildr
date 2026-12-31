/** Older hosts and non-npm installers still supply ordinary status text. */
export function DownloadStatus({ message }: { message: string }) {
  const [name, amount, source, ...details] = message.split(' · ');
  if (!name.startsWith('正在下载 ') || !amount || !source) return <span>{message}</span>;
  const match = amount.match(/（(\d{1,3})%）$/);
  const percent = match ? Math.min(100, Number(match[1])) : undefined;
  return (
    <div className="ac-download">
      <div>
        <strong>{name}</strong>
        {percent !== undefined && <b>{percent}%</b>}
      </div>
      <progress max={100} value={percent} aria-label={name} />
      <div>
        <span>{amount.replace(/（\d+%）$/, '')}</span>
        <span>{details.join(' · ')}</span>
      </div>
      <small>下载源：{source}</small>
    </div>
  );
}

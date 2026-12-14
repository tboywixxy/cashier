"use client";
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <main className="authwrap">
      <div className="authcard">
        <h1>Couldn’t load records</h1>
        <p className="muted">{error.message}</p>
        <button className="btn" onClick={() => reset()}>
          Try again
        </button>
      </div>
    </main>
  );
}

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {})
export const errMsg = (reason: unknown) => reason instanceof Error ? reason.message : "request failed"
export const attUrl = (sha: string, base = "") => `${base}/api/attachment/${encodeURIComponent(sha)}`
export const attGet = (sha: string, token: string, base = "") => fetch(attUrl(sha, base), { headers: auth(token) })

export function putFile(file: File, token: string, base = ""): Promise<{ sha256: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest(), fail = () => reject(new Error("upload"))
    xhr.open("PUT", `${base}/api/attachment`)
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`)
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name))
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as { sha256?: string }
        if (xhr.status >= 200 && xhr.status < 300 && typeof body.sha256 === "string" && body.sha256) resolve({ sha256: body.sha256 })
        else fail()
      } catch { fail() }
    }
    xhr.onerror = fail
    xhr.send(file)
  })
}

export function postDetach(id: string, sha: string, token: string, base = ""): void {
  void fetch(`${base}/api/action`, {
    method: "POST", keepalive: true,
    headers: { "Content-Type": "application/json", ...auth(token) },
    body: JSON.stringify({ action: "detach", id, sha256: sha }),
  }).catch(() => {})
}

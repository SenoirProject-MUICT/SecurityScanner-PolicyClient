/** GitHub takes the App manifest as a form POST from the browser, so the page leaves for GitHub. */
export function postManifestToGithub(postUrl: string, manifest: string) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = postUrl
  form.hidden = true
  const field = document.createElement('input')
  field.type = 'hidden'
  field.name = 'manifest'
  field.value = manifest
  form.append(field)
  document.body.append(form)
  form.submit()
}

{{- define "toagis.labels" -}}
app.kubernetes.io/name: toagis
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- define "toagis.image" -}}
{{ required "image.repository is required" .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end }}
{{- define "toagis.env" -}}
- { name: TOAGIS_PUBLIC_URL, value: {{ required "publicUrl is required" .Values.publicUrl | quote }} }
- { name: TOAGIS_AUTH_MODE, value: {{ .Values.auth.mode | quote }} }
{{- if eq .Values.auth.mode "oidc" }}
- { name: TOAGIS_OIDC_ISSUER, value: {{ required "auth.oidc.issuer is required" .Values.auth.oidc.issuer | quote }} }
- { name: TOAGIS_OIDC_CLIENT_ID, value: {{ required "auth.oidc.clientId is required" .Values.auth.oidc.clientId | quote }} }
{{- end }}
{{- if .Values.trustProxy }}
- { name: TOAGIS_TRUST_PROXY, value: {{ .Values.trustProxy | quote }} }
{{- end }}
{{- end }}
{{- define "toagis.pod" -}}
automountServiceAccountToken: false
securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: RuntimeDefault } }
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{ toYaml . | nindent 2 }}
{{- end }}
{{- end }}
{{- define "toagis.container" -}}
image: {{ include "toagis.image" . | quote }}
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: [ALL] } }
envFrom: [{ secretRef: { name: {{ .Values.existingSecret }} } }]
env: {{ include "toagis.env" . | nindent 2 }}
{{- end }}

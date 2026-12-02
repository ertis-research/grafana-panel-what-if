import React, { useContext } from 'react'
import { css } from '@emotion/css'
import { GrafanaTheme2 } from '@grafana/data'
import { LinkButton, useStyles2 } from '@grafana/ui'
import { Context } from 'utils/utils'
import { DOCS_URL } from 'utils/constants'

/** Shown instead of the workflow when the panel has no models configured yet. */
export const EmptyState: React.FC = () => {
  const context = useContext(Context)
  const styles = useStyles2(getStyles)
  const texts = context.messages._panel._emptyState

  return (
    <div className={styles.container} style={{ width: context.width, height: context.height }}>
      <div className={styles.content}>
        <h3 className={styles.title}>{texts.title}</h3>
        <p className={styles.description}>{texts.description}</p>
        <LinkButton href={DOCS_URL} target="_blank" rel="noopener noreferrer" icon="book" variant="secondary">
          {texts.docsButton}
        </LinkButton>
      </div>
    </div>
  )
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'auto',
    padding: theme.spacing(2),
    boxSizing: 'border-box',
    backgroundColor: theme.colors.background.primary,
    color: theme.colors.text.primary,
  }),
  content: css({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    maxWidth: '480px',
    margin: 'auto',
  }),
  title: css({
    marginBottom: theme.spacing(1),
  }),
  description: css({
    color: theme.colors.text.secondary,
    marginBottom: theme.spacing(2),
  }),
})

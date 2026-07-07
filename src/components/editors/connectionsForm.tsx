import React, { useEffect, useState } from 'react';
import { Button, InlineField, InlineFieldRow, Input, Select, useTheme2, RadioButtonGroup, DeleteButton, CodeEditor } from '@grafana/ui';
import { css } from '@emotion/css';
import { IModelConnection, Method, ICredentials, ConnectionType } from 'utils/types';
import { enumToSelect } from 'utils/utils';
import { getDataSourceSrv } from '@grafana/runtime';
import { SelectableValue } from '@grafana/data';
import { infinityDatasourceType } from 'utils/constants';

interface Props {
    connections: IModelConnection[];
    setConnections: (connections: IModelConnection[]) => void;
    disabled: boolean;
}

export const ConnectionsForm: React.FC<Props> = ({ connections, setConnections, disabled }) => {
    const methodList = enumToSelect(Method);
    const [infinityDatasources, setInfinityDatasources] = useState<Array<SelectableValue<string>>>([]);

    const connectionTypeOptions = [
        { label: 'Infinity Data Source', value: ConnectionType.Infinity },
        { label: 'Direct URL', value: ConnectionType.Insecure }
    ];

    useEffect(() => {
        const dsList = getDataSourceSrv().getList();
        const infinityDs = dsList
            .filter(ds => ds.type === infinityDatasourceType || ds.meta.id === infinityDatasourceType)
            .map(ds => ({ label: ds.name, value: ds.uid }));

        setInfinityDatasources(infinityDs);
    }, []);

    useEffect(() => {
        const hasMissingUid = connections.some(conn => !conn.uid);
        
        if (hasMissingUid) {
            const updatedConnections = connections.map(conn => {
                if (!conn.uid) {
                    return { ...conn, uid: crypto.randomUUID() };
                }
                return conn;
            });
            setConnections(updatedConnections);
        }
    }, [connections, setConnections]);

    const handleAddConnection = () => {
        // Por defecto lo creamos como 'infinity' si hay datasources disponibles, sino 'insecure'
        const defaultType = infinityDatasources.length > 0 ? ConnectionType.Infinity : ConnectionType.Insecure;
        setConnections([...connections, { uid: crypto.randomUUID(), url: "", method: Method.GET, type: defaultType }]);
    }

    const handleRemoveConnection = (index: number) => {
        const newConns = [...connections];
        newConns.splice(index, 1);
        setConnections(newConns);
    }

    const handleChangeConnection = (index: number, field: keyof IModelConnection, value: any) => {
        const newConns = [...connections];
        newConns[index] = { ...newConns[index], [field]: value } as IModelConnection;

        // Limpiamos datos residuales si cambiamos de tipo
        if (field === 'type') {
            if (value === ConnectionType.Infinity) {
                newConns[index].credentials = undefined; // Infinity maneja sus propias credenciales
            } else {
                newConns[index].datasourceUid = undefined;
            }
        }

        setConnections(newConns);
    }

    const handleConnectionCredentials = (index: number, field: keyof ICredentials, value: string) => {
        const newConns = [...connections];
        const currentCreds = newConns[index].credentials || { username: "", password: "" };
        newConns[index].credentials = { ...currentCreds, [field]: value };
        setConnections(newConns);
    }

    const checkValueField = (value?: string) => {
        return value !== undefined && value.trim() !== "";
    }

    return (
        <div className={css({ color: useTheme2().colors.text.primary })}>
            {connections.map((conn, index) => {
                const currentType = conn.type || ConnectionType.Insecure; 
                return (
                    <div key={index} style={{ width: '100%', display: 'flex', marginBottom: '15px' }}>
                        <b style={{ width: '20px', height: '30px', display: 'flex', alignItems: 'center' }}>{index + 1}</b>
                        <div className='verticalDiv' style={{ width: '100%' }}>
                            <InlineFieldRow>
                                <InlineField label="Name" labelWidth={14} grow disabled={disabled}>
                                    <Input
                                        disabled={disabled}
                                        value={conn.name}
                                        onChange={(e) => handleChangeConnection(index, 'name', e.currentTarget.value)}
                                    />
                                </InlineField>
                            </InlineFieldRow>

                            <div style={{ marginBottom: '5px' }}>
                                <RadioButtonGroup
                                    options={connectionTypeOptions}
                                    value={currentType}
                                    onChange={(v) => handleChangeConnection(index, 'type', v)}
                                    disabled={disabled}
                                />
                            </div>

                            {/* MODO INFINITY */}
                            {currentType === ConnectionType.Infinity && (
                                <>
                                    <InlineFieldRow>
                                        <InlineField label="Data Source" labelWidth={14} required grow disabled={disabled}>
                                            <Select
                                                value={infinityDatasources.find(ds => ds.value === conn.datasourceUid)}
                                                options={infinityDatasources}
                                                onChange={(v) => handleChangeConnection(index, 'datasourceUid', v.value)}
                                                disabled={disabled}
                                                menuPosition='fixed'
                                                placeholder="Select Infinity DS..."
                                            />
                                        </InlineField>
                                    </InlineFieldRow>
                                    <InlineFieldRow>
                                        <InlineField label="Method" labelWidth={14} required disabled={disabled}>
                                            <Select
                                                value={methodList.find(m => m.value === conn.method) || { label: Method.GET, value: Method.GET }}
                                                width={14}
                                                options={methodList}
                                                onChange={(v) => handleChangeConnection(index, 'method', v.value)}
                                                disabled={disabled}
                                                menuPosition='fixed'
                                            />
                                        </InlineField>
                                        <InlineField label="Path" labelWidth={16} grow required disabled={disabled} tooltip="Ej: /api/v1/status">
                                            <Input disabled={disabled} value={conn.url} onChange={(e) => handleChangeConnection(index, 'url', e.currentTarget.value)} required placeholder="/relative-path" />
                                        </InlineField>
                                    </InlineFieldRow>
                                </>
                            )}

                            {/* MODO INSEGURO (Legacy) */}
                            {currentType === ConnectionType.Insecure && (
                                <>
                                    <InlineFieldRow>
                                        <InlineField label="Method" labelWidth={14} required disabled={disabled}>
                                            <Select
                                                value={methodList.find(m => m.value === conn.method) || { label: Method.GET, value: Method.GET }}
                                                width={14}
                                                options={methodList}
                                                onChange={(v) => handleChangeConnection(index, 'method', v.value)}
                                                disabled={disabled}
                                                menuPosition='fixed'
                                            />
                                        </InlineField>
                                        <InlineField label="Full URL" labelWidth={12} grow required disabled={disabled}>
                                            <Input disabled={disabled} value={conn.url} onChange={(e) => handleChangeConnection(index, 'url', e.currentTarget.value)} required placeholder="https://..." />
                                        </InlineField>
                                    </InlineFieldRow>
                                    <InlineFieldRow>
                                        <InlineField label="Username" labelWidth={14} grow disabled={disabled}>
                                            <Input disabled={disabled} required={checkValueField(conn.credentials?.password)}
                                                value={conn.credentials?.username || ''} onChange={(e) => handleConnectionCredentials(index, 'username', e.currentTarget.value)} />
                                        </InlineField>
                                        <InlineField label="Password" labelWidth={12} grow disabled={disabled}>
                                            <Input type='password' disabled={disabled} required={checkValueField(conn.credentials?.username)}
                                                value={conn.credentials?.password || ''} onChange={(e) => handleConnectionCredentials(index, 'password', e.currentTarget.value)} />
                                        </InlineField>
                                    </InlineFieldRow>
                                </>
                            )}
                            {/* --- INICIO DE CAMBIOS: SCALER Y PREPROCESS OPCIONALES E INDEPENDIENTES --- */}
                            <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                
                                {conn.scaler !== undefined ? (
                                    <div style={{ padding: '10px', border: `1px solid ${useTheme2().colors.border.weak}`, borderRadius: '2px' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                            <span style={{ fontSize: '12px', color: useTheme2().colors.text.secondary }}>
                                                <i>Note: This specific scaler will override the global default setting.</i>
                                            </span>
                                            <Button variant="destructive" size="sm" fill="text" icon="trash-alt" disabled={disabled} onClick={() => handleChangeConnection(index, 'scaler', undefined)}>
                                                Remove custom scaler
                                            </Button>
                                        </div>
                                        <InlineField label='Scaler' labelWidth={12} disabled={disabled} grow>
                                            <div style={{ width: '100%', opacity: disabled ? 0.5 : 1 }}>
                                                <CodeEditor
                                                    language='JSON'
                                                    // Convertimos el objeto a string formateado para el editor
                                                    value={conn.scaler ? JSON.stringify(conn.scaler, null, 2) : ''}
                                                    height={150}
                                                    onBlur={(c) => {
                                                        try {
                                                            // Si hay texto, lo parseamos. Si está vacío, lo ponemos como undefined.
                                                            const parsedScaler = (c.trim() !== "") ? JSON.parse(c) : undefined;
                                                            handleChangeConnection(index, 'scaler', parsedScaler);
                                                        } catch (e) {
                                                            console.error("Invalid JSON format in Scaler", e);
                                                            // Opcional: podrías mostrar una notificación de error aquí
                                                        }
                                                    }}
                                                    showLineNumbers={true}
                                                    showMiniMap={false}
                                                    readOnly={disabled}
                                                    monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                                                />
                                            </div>
                                        </InlineField>
                                    </div>
                                ) : (
                                    <div>
                                        <Button 
                                            variant="secondary" 
                                            size="sm" 
                                            icon="plus" 
                                            disabled={disabled} 
                                            // Inyectamos el objeto directamente en vez de un string
                                            onClick={() => handleChangeConnection(index, 'scaler', { mean: [], scale: [] })}
                                        >
                                            Add specific scaler
                                        </Button>
                                    </div>
                                )}

                                {/* BLOQUE PRE-PROCESS */}
                                {conn.preprocess !== undefined ? (
                                    <div style={{ padding: '10px', border: `1px solid ${useTheme2().colors.border.weak}`, borderRadius: '2px' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                            <span style={{ fontSize: '12px', color: useTheme2().colors.text.secondary }}>
                                                <i>Note: This specific pre-process will override the global default setting.</i>
                                            </span>
                                            <Button variant="destructive" size="sm" fill="text" icon="trash-alt" disabled={disabled} onClick={() => handleChangeConnection(index, 'preprocess', undefined)}>
                                                Remove custom pre-process
                                            </Button>
                                        </div>
                                        <InlineField label={"Pre-process"} disabled={disabled} labelWidth={12} grow>
                                            <div style={{ width: '100%', opacity: disabled ? 0.5 : 1 }}>
                                                <CodeEditor
                                                    language='JavaScript'
                                                    value={conn.preprocess}
                                                    height={150}
                                                    onBlur={(c) => handleChangeConnection(index, 'preprocess', c)}
                                                    showLineNumbers={true}
                                                    showMiniMap={false}
                                                    readOnly={disabled}
                                                    monacoOptions={{ formatOnPaste: true, formatOnType: true }}
                                                />
                                            </div>
                                        </InlineField>
                                    </div>
                                ) : (
                                    <div>
                                        <Button variant="secondary" size="sm" icon="plus" disabled={disabled} onClick={() => handleChangeConnection(index, 'preprocess', '')}>
                                            Add specific pre-process
                                        </Button>
                                    </div>
                                )}

                            </div>
                            {/* --- FIN DE CAMBIOS --- */}
                        </div>
                        <div style={{ height: '30px', display: 'flex', alignItems: 'center', zIndex: 1 }}>
                            <DeleteButton
                                disabled={disabled || connections.length === 1}
                                onConfirm={() => handleRemoveConnection(index)}
                            />
                        </div>
                    </div>
                );
            })}

            <Button variant='secondary' icon='plus' disabled={disabled} onClick={handleAddConnection} style={{ marginTop: '10px' }}>
                Add connection
            </Button>
        </div>
    );
}



